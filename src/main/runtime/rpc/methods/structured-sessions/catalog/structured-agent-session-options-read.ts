import { allowBackgroundProviderProbes } from '../../../../../../shared/privacy/privacy-policy'
import {
  AGENT_SESSION_COHERENT_MODEL_CATALOG_CAPABILITY,
  AGENT_SESSION_MODEL_CATALOG_PROGRESS_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
// options reads at-rest records/catalogs or the live provider; modelCatalog reads stored/start-published facts without waiting on attach.
// Older hosts return method_not_found (mobile may see forbidden); clients retain static seeds.

import { defineMethod } from '../../../core'
import { SHARE_BY_SESSION } from '../../../../../../shared/bots/bot-share-rpc-methods'
import { withTimeout } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import { isFloatingWorkspaceSelector } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-listing-waiters'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from '../creation/structured-agent-session-gate'
import {
  HandoffStatusParams,
  ModelCatalogParams,
  OptionsParams
} from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import { ContinuationContextParams } from '../../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-identifiers'
import { agentSessionPinnedLaunchDirectory } from '../../../../agent-session/records/agent-session-record-launch-directory'
import { optionCatalogAgent } from '../../../../../../shared/agent-session/options/option-catalog-agent'
import {
  clientRequestsCommands,
  clientReadsOptionsWithoutModel
} from '../structured-agent-session-policy'
import type { AgentSessionModelCatalogResult } from '../../../../../../shared/agent-session/agent-session-wire'
import { structuredAgentSessionOptionModels } from '../../../../../native-chat/agent-session-wire/options/structured-agent-session-option-models'
import { finishedListingIds } from '../../../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'

export const STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS = [
  defineMethod({
    name: 'agentSession.continuationContext',
    permission: 'workspace',
    share: 'not-shared',
    params: ContinuationContextParams,
    handler: async (params, ctx) =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).continuationContext(params)
  }),
  defineMethod({
    name: 'agentSession.handoffStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: HandoffStatusParams,
    handler: async (params, ctx) =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).handoffStatus(params.sessionId)
  }),
  defineMethod({
    name: 'agentSession.commands',
    permission: 'workspace',
    share: 'not-shared',
    params: OptionsParams,
    handler: async (params, ctx) =>
      (await requireInstalledStructuredHost(ctx, params.sessionId)).readCommands(
        params.sessionId,
        clientRequestsCommands(ctx)
      )
  }),
  defineMethod({
    name: 'agentSession.options',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: OptionsParams,
    handler: async (params, ctx) => {
      const readsWithoutModel = clientReadsOptionsWithoutModel(ctx)
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      const options = await host.readOptions(params.sessionId, { readsWithoutModel })
      const conversation = host.deps.store.getConversation(params.sessionId)
      const result = { ...options, sessionNeverStarted: conversation?.neverStarted }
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
    params: ModelCatalogParams,
    // Session reads may build the host; session-less terminal reads must not open unused structured journals.
    handler: async ({ worktree, savedOnly: useSaved, ...input }, ctx) => {
      const readSavedOnly = () =>
        Boolean(
          useSaved ||
          (!input.relist && !allowBackgroundProviderProbes(ctx.runtime.getPrivacyPolicySettings()))
        )
      const params = { ...input, savedOnly: readSavedOnly() }
      requireStructuredAgentAudience(ctx, params.agent)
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
          : await ctx.runtime.structuredAgentModelCatalog()
        if (!catalog) {
          return { origin: 'unknown' }
        }
        // A floating chat runs in the folder it was created in, not the floating setting's current one.
        const launchDirectory = record ? agentSessionPinnedLaunchDirectory(record) : undefined
        const waits = !params.savedOnly && params.waitForListing === true
        const deadline = Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS
        // Only a floating folder touches the filesystem; a read that doesn't wait never waits on it.
        const resolving =
          launchDirectory || worktree === undefined
            ? undefined
            : ctx.runtime.resolveStructuredAgentCatalogWorkspacePath(worktree)
        const later = !waits && isFloatingWorkspaceSelector(worktree)
        const request = {
          ...params,
          agent: optionCatalogAgent(params.agent),
          ...scope,
          progress:
            ctx.clientKind === undefined ||
            ctx.clientCapabilities?.includes(AGENT_SESSION_MODEL_CATALOG_PROGRESS_CAPABILITY) ===
              true,
          ...(waits && resolving ? { deadline } : {}),
          ...(launchDirectory
            ? { workspacePath: launchDirectory }
            : !resolving
              ? {}
              : {
                  // Past the read's own budget, a stalled mount reads as a workspace this host
                  // can't inspect: no default and no exact listing.
                  workspacePath: later
                    ? null
                    : await withTimeout(resolving, Math.max(0, deadline - Date.now()), null)
                })
        }
        request.savedOnly ||= readSavedOnly()
        const follows = later && resolving && !request.savedOnly
        if (follows) {
          // The listing for the folder it resolves to starts once it does, inside this read's own
          // budget and retirement; the answer says so, so the picker follows with a waiting read.
          const operation = catalog.captureRead({ ...request, deadline })
          void withTimeout(resolving, Math.max(0, deadline - Date.now()), null).then(
            (workspacePath) => {
              if (workspacePath && operation.current() && !readSavedOnly()) {
                void catalog.demand({ ...request, workspacePath, deadline, operation })
              }
            }
          )
        }
        // A floating read lists the folder it resolves to (above), never the unresolved one.
        if (!waits && !host && !request.savedOnly && !follows) {
          void catalog.demand(request)
        }
        const result = host ? await host.readModelCatalog(request) : await catalog.read(request)
        return follows ? { ...result, listingInProgress: true } : result
      }
      const listing = await read()
      const own = record?.provider === params.agent ? record : null
      // Preserve a reopened chat's own model even if unlisted; new-chat reads instead seed the next picker.
      return !coherent &&
        own &&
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
