import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { runAsWslMovedChat } from '../../../../../wsl/host-lifecycle/wsl-moved-chat-scope'
import {
  AGENT_SESSION_CODEX_PROVIDER_MODELS_CLIENT_CAPABILITY,
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  AGENT_SESSION_MODEL_CATALOG_PROGRESS_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
// options reads at-rest records/catalogs or the live provider; modelCatalog reads stored/start-published facts without waiting on attach.
// Older hosts return method_not_found (mobile may see forbidden); clients retain static seeds.

import { defineMethod, type RpcContext } from '../../../core'
import { SHARE_BY_SESSION } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import { isFloatingWorkspaceSelector } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import type {
  AgentModelCatalogReadParams,
  AgentModelCatalogService
} from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-listing-waiters'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../creation/structured-agent-session-gate'
import {
  CommandsParams,
  HandoffStatusParams,
  ModelCatalogParams,
  OptionsParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { ContinuationContextParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-identifiers'
import { agentSessionPinnedLaunchDirectory } from '../../../../agent-session/records/agent-session-record-launch-directory'
import { blockedWslDistroForPath } from '../../../../../wsl/filesystem/wsl-path-blocked-distro'
import { optionCatalogAgent } from '../../../../../../shared/agent-session/options/option-catalog-agent'
import {
  clientRequestsCommands,
  clientReadsOptionsWithoutModel,
  clientReadsStructuredSessionAgent
} from '../structured-agent-session-policy'
import type {
  AgentSessionCommandsResult,
  AgentSessionModelCatalogResult,
  AgentSessionSlashCommand
} from '../../../../../../shared/agent-session/agent-session-wire'
import {
  boundPickerText,
  PICKER_ARGUMENT_HINT_MAX_CHARS,
  PICKER_DISPLAY_NAME_MAX_CHARS
} from '../../../../../../shared/native-chat/input/composer/bound-picker-text'
import { structuredAgentSessionOptionModels } from '../../../../../native-chat/agent-session-wire/options/structured-agent-session-option-models'
import { readPickedAgentCommands } from './structured-agent-session-picked-commands'
import { refreshModelRequirementsInBackground } from '../../../../../agent-cli-update/agent-cli-model-requirements'
import { independentAgentModelCatalog } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { finishedListingIds } from '../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { isCodexProviderModelId } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

/** Finding which list applies reads config files, which a slow disk or network home can stall. */
const SAVED_ROWS_WAIT_MS = 300

const readSavedRows = (
  catalog: AgentModelCatalogService,
  request: AgentModelCatalogReadParams
): Promise<AgentSessionModelCatalogResult> =>
  catalog.prepareSaved({ ...request, deadline: Date.now() + SAVED_ROWS_WAIT_MS })

/** The first read after a restart hands over the saved list while the agent lists again. */
async function readWithSavedRows(
  catalog: AgentModelCatalogService,
  request: AgentModelCatalogReadParams
): Promise<AgentSessionModelCatalogResult> {
  const answer = await catalog.demandAndRead(request)
  if (answer.origin !== 'unknown' || answer.unavailable || !answer.listingInProgress) {
    return answer
  }
  const saved = await readSavedRows(catalog, request)
  return saved.origin === 'unknown' ? answer : { ...saved, listingInProgress: true }
}

type CommandAdds<Field extends keyof AgentSessionSlashCommand> = AddedReplyField<
  AgentSessionSlashCommand,
  Field
>

function clientReadsCodexProviderModels(ctx: RpcContext): boolean {
  return (
    ctx.clientKind === undefined ||
    ctx.clientCapabilities?.includes(AGENT_SESSION_CODEX_PROVIDER_MODELS_CLIENT_CAPABILITY) === true
  )
}

function projectCommandForMobile(command: AgentSessionSlashCommand): AgentSessionSlashCommand {
  const {
    description: rawDescription,
    displayName: rawDisplayName,
    argumentHint: rawHint,
    unavailableReason: rawUnavailable,
    path,
    ...rest
  } = command
  const description = boundPickerText(rawDescription)
  const displayName = boundPickerText(rawDisplayName, PICKER_DISPLAY_NAME_MAX_CHARS)
  const argumentHint = boundPickerText(rawHint, PICKER_ARGUMENT_HINT_MAX_CHARS)
  const unavailableReason = boundPickerText(rawUnavailable)
  const keepPath =
    command.kind === 'skill' ||
    (command.name.startsWith('skill:') && command.name.length > 'skill:'.length)
  return {
    ...rest,
    ...(description ? ({ description } satisfies CommandAdds<'description'>) : {}),
    ...(displayName ? ({ displayName } satisfies CommandAdds<'displayName'>) : {}),
    ...(argumentHint ? ({ argumentHint } satisfies CommandAdds<'argumentHint'>) : {}),
    ...(keepPath && path ? ({ path } satisfies CommandAdds<'path'>) : {}),
    ...(unavailableReason ? ({ unavailableReason } satisfies CommandAdds<'unavailableReason'>) : {})
  }
}

function projectCommandsReplyForMobile(
  reply: AgentSessionCommandsResult
): AgentSessionCommandsResult {
  return reply.commands
    ? { ...reply, commands: reply.commands.map(projectCommandForMobile) }
    : reply
}

export const STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS = [
  defineMethod({
    name: 'agentSession.continuationContext',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ContinuationContextParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.continuationContext']> =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).continuationContext(params)
  }),
  defineMethod({
    name: 'agentSession.handoffStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: HandoffStatusParams,
    handler: async (params, ctx) =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).handoffStatus(params.sessionId)
  }),
  defineMethod({
    name: 'agentSession.commands',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: CommandsParams,
    handler: async (
      { sessionId, pickedAgent },
      ctx
    ): Promise<RpcResultByMethod['agentSession.commands']> => {
      // A pick this client can't run gets no list; a refusal would only be retried.
      if (pickedAgent && !clientReadsStructuredSessionAgent(ctx, pickedAgent.agent)) {
        return {}
      }
      const host = await requireInstalledStructuredHost(ctx, sessionId)
      const reply =
        pickedAgent === undefined
          ? await host.reads.readCommands(sessionId, clientRequestsCommands(ctx))
          : await readPickedAgentCommands(host, ctx.runtime.parts.chatHost, sessionId, pickedAgent)
      return ctx.clientKind === 'mobile' ? projectCommandsReplyForMobile(reply) : reply
    }
  }),
  defineMethod({
    name: 'agentSession.options',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: OptionsParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.options']> => {
      const readsWithoutModel = clientReadsOptionsWithoutModel(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const options = await host.mutations.readOptions(params.sessionId, { readsWithoutModel })
      const conversation = host.deps.store.getConversation(params.sessionId)
      const result = {
        ...options,
        sessionNeverStarted: conversation?.neverStarted
      } satisfies RpcResultByMethod['agentSession.options']
      if (conversation?.provider === 'codex' && !clientReadsCodexProviderModels(ctx)) {
        result.models = result.models.filter(
          ({ id }) => id === result.current.model || !isCodexProviderModelId(id)
        )
        result.listedModelIds = result.listedModelIds?.filter((id) => !isCodexProviderModelId(id))
      }
      if (result.current.model === undefined && !readsWithoutModel) {
        return {
          ...result,
          current: { ...result.current, model: '' },
          models: [
            { id: '', label: 'Model not reported', isDefault: false, efforts: [] },
            ...result.models.filter((model) => model.id !== '')
          ]
        }
      }
      return result
    }
  }),
  defineMethod({
    name: 'agentSession.modelCatalog',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: ModelCatalogParams,
    // Session reads may build the host; session-less terminal reads must not open unused structured journals.
    handler: async (
      { worktree, ...params },
      ctx
    ): Promise<RpcResultByMethod['agentSession.modelCatalog']> => {
      requireStructuredAgentAudience(ctx, params.agent)
      if (!params.savedOnly && independentAgentModelCatalog(optionCatalogAgent(params.agent))) {
        refreshModelRequirementsInBackground()
      }
      const host =
        params.sessionId === undefined
          ? null
          : await requireInstalledStructuredHost(ctx, params.sessionId)
      const record =
        params.sessionId === undefined ? null : host?.deps.store.getConversation(params.sessionId)
      const coherent =
        ctx.clientKind === undefined ||
        ctx.clientCapabilities?.includes(AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY) === true
      const scope = coherent ? {} : { legacy: true }
      const read = async (): Promise<AgentSessionModelCatalogResult> => {
        const catalog = host
          ? host.deps.modelCatalog
          : await ctx.runtime.parts.chatHost.structuredAgentModelCatalog()
        if (!catalog) {
          return { origin: 'unknown' }
        }
        // A floating chat runs in the folder it was created in, not the floating setting's current one.
        const launchDirectory = record ? agentSessionPinnedLaunchDirectory(record) : undefined
        const waits = !params.savedOnly && params.waitForListing === true
        const deadline = Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS
        // Only a floating folder touches the filesystem here, and a read that doesn't wait never
        // waits on it; its demand waits at most AGENT_MODEL_CATALOG_INPUT_CHECK_WAIT_MS on inputs.
        const resolving =
          launchDirectory || worktree === undefined
            ? undefined
            : ctx.runtime.parts.chats.modelCatalogWorkspaceFolder.resolve(worktree)
        // Showing models must not boot a stopped distro; null reads as uninspectable.
        const readable = async (folder: string | null): Promise<string | null> =>
          folder && (await blockedWslDistroForPath(folder)) ? null : folder
        const inTime = (folder: Promise<string | null>): Promise<string | null> =>
          withTimeout(folder.then(readable), Math.max(0, deadline - Date.now()), null)
        const later = !waits && isFloatingWorkspaceSelector(worktree)
        const request = {
          ...params,
          agent: optionCatalogAgent(params.agent),
          ...scope,
          progress:
            ctx.clientKind === undefined ||
            ctx.clientCapabilities?.includes(AGENT_SESSION_MODEL_CATALOG_PROGRESS_CAPABILITY) ===
              true,
          ...(waits && (resolving || launchDirectory) ? { deadline } : {}),
          ...(launchDirectory
            ? { workspacePath: await inTime(Promise.resolve(launchDirectory)) }
            : !resolving
              ? {}
              : {
                  // Past the read's own budget, a stalled mount reads as a workspace this host
                  // can't inspect: no default and no exact listing.
                  workspacePath: later ? null : await inTime(resolving)
                })
        }
        const follows = later && resolving && !params.savedOnly
        if (follows) {
          // The listing for the folder it resolves to starts once it does, inside this read's own
          // budget and retirement; the answer says so, so the picker follows with a waiting read.
          const operation = catalog.captureRead({ ...request, deadline })
          void inTime(resolving).then((workspacePath) => {
            if (workspacePath && operation.current()) {
              void catalog.demand({ ...request, workspacePath, deadline, operation })
            }
          })
        }
        // A floating read lists the folder it resolves to (above), never the unresolved one.
        const demands = !waits && !params.savedOnly && !follows
        const result = host
          ? await host.reads.readModelCatalog(request)
          : params.savedOnly
            ? await readSavedRows(catalog, request)
            : demands
              ? await readWithSavedRows(catalog, request)
              : await catalog.read(request)
        return follows ? { ...result, listingInProgress: true } : result
      }
      const result = await runAsWslMovedChat(record?.location, read)
      const readsProviderModels = params.agent !== 'codex' || clientReadsCodexProviderModels(ctx)
      const readable =
        readsProviderModels || result.origin === 'unknown'
          ? []
          : result.models.filter(({ id }) => !isCodexProviderModelId(id))
      const listing =
        readsProviderModels || result.origin === 'unknown'
          ? result
          : readable.length > 0
            ? { ...result, models: readable }
            : // Only a signed-out listing holds nothing but other providers' models.
              { origin: 'unknown' as const, unavailable: { reason: 'notSignedIn' as const } }
      const own = record?.provider === params.agent ? record : null
      // Preserve a reopened chat's own model even if unlisted; new-chat reads instead seed the next picker.
      return !coherent &&
        own &&
        (readsProviderModels || !isCodexProviderModelId(own.options?.model ?? '')) &&
        worktree === undefined &&
        finishedListingIds(listing) &&
        listing.origin !== 'unknown'
        ? {
            ...listing,
            models: structuredAgentSessionOptionModels(
              params.agent,
              listing.models,
              own.options?.model,
              (row) => row
            )
          }
        : listing
    }
  })
]
