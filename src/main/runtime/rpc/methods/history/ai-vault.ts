import { prepareStructuredChatCliFork } from '../../../../ai-vault/structured-sessions/structured-chat-cli-fork'
import { writeAiVaultSessionHandoffSnapshot } from '../../../../ai-vault/session-handoff-snapshot'
import { prepareAiVaultSessionHandoffPrompts } from '../../../../ai-vault/session-handoff-prompt'
import {
  AiVaultSearchRequestSchema,
  AiVaultSearchStatusRequestSchema,
  AiVaultSetSearchEnabledParamsSchema
} from '../../../../../shared/ai-vault/search/ai-vault-search-contract'
import { sessionSearchTransportForClient } from '../../../../../shared/ai-vault/search/ai-vault-search-transport'
import type { AiVaultSearchNamedSession } from '../../../../../shared/ai-vault/search/ai-vault-search-title-match'
import {
  searchSessionService,
  sessionSearchServiceStatus
} from '../../../../ai-vault-search/session-search-service-registry'
import { sessionSearchScopeCatalog } from '../../../../ai-vault-search/scope/session-search-scope-catalog'
import { resolveWorkspaceSearchOwner } from '../../../../ai-vault-search/scope/workspace-search-owner-resolution'
import { defineMethod } from '../../core'
import { AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY } from '../../../../../shared/ai-vault/contracts/ai-vault-runtime-capabilities'
import { conditionalAiVaultListResult } from '../../../../ai-vault/listing/session-list-fingerprint'
import { restampAiVaultListResult } from '../../../../ai-vault/listing/session-list-results'
import { copyStructuredChatConversation } from '../../../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import type { AiVaultPrepareSessionResumeArgs } from '../../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { hasAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
import {
  withInstalledOpenCode2Command,
  withInstalledOpenCode2SearchCommands
} from '../../../../opencode2/installed-opencode2-command'
import {
  ensureAntigravitySlotDeleteOwnership,
  prepareAntigravitySlotTerminalResume
} from '../../../../ai-vault/deletion/host-session-delete'
import { describeAiVaultScanError } from '../../../../../shared/ai-vault/scanning/ai-vault-scan-error-message'
import {
  assertLegacyAiVaultResumeAllowed,
  finalizeUnprojectedSearchResponse,
  projectStructuredAiVaultSessions,
  searchWithStructuredOwners
} from '../../../../ai-vault/structured-sessions/structured-session-ownership'
import {
  filterProjectedAiVaultSessionsByWorkspaceOwner,
  workspaceScopeOwnerFromListArgs
} from '../../../../ai-vault/structured-sessions/workspace-scope-ownership'
import {
  ensurePersistedStructuredAgentSessionHostUnlessRefused,
  tryEnsureStructuredAgentSessionHostForResume
} from '../../../agent-session/installation/structured-agent-session-host-refusal'
import {
  clientOpensStructuredChatFromHistory,
  supportsStructuredAgentSessions
} from '../structured-sessions/structured-agent-session-policy'
import {
  AiVaultDeleteSessionParams,
  AiVaultListSessionsParams,
  AiVaultPrepareSessionHandoffParams,
  AiVaultPrepareSessionHandoffPromptParams,
  AiVaultPrepareSessionResumeParams,
  AiVaultSessionTitlesParams
} from '../../../../../shared/rpc-contract/ai-vault/ai-vault-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const AI_VAULT_METHODS = [
  defineMethod({
    name: 'aiVault.searchSessions',
    requires: ['sessionSearch'],
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiVaultSearchRequestSchema,
    handler: async (params, context) => {
      const transport = sessionSearchTransportForClient(context.clientKind)
      const search = (
        chatNamed?: AiVaultSearchNamedSession[],
        placedSessionKeys?: readonly string[]
      ) =>
        searchSessionService(params, transport, undefined, {
          redact: false,
          chatNamed,
          placedSessionKeys
        })
      const workspaceOwner = resolveWorkspaceSearchOwner(params.within, sessionSearchScopeCatalog())
      // Suppress unowned journal hits before transport redaction strips source.filePath.
      const response = supportsStructuredAgentSessions(context)
        ? await searchWithStructuredOwners(search, {
            query: params.titles === false ? undefined : params.query,
            ensureHost: () =>
              ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
                context.runtime.parts.chatHost.ensureStructuredAgentSessionHost()
              ),
            transport,
            opensChat: (agent) => clientOpensStructuredChatFromHistory(context, agent),
            workspaceOwner
          })
        : finalizeUnprojectedSearchResponse(await search(), transport)
      return withInstalledOpenCode2SearchCommands(response)
    }
  }),
  defineMethod({
    name: 'aiVault.searchStatus',
    requires: ['sessionSearch'],
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiVaultSearchStatusRequestSchema,
    handler: (params, { clientKind }) =>
      sessionSearchServiceStatus(params, sessionSearchTransportForClient(clientKind))
  }),
  defineMethod({
    name: 'aiVault.setSearchEnabled',
    requires: ['sessionSearch'],
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultSetSearchEnabledParamsSchema,
    handler: async (params, { runtime, clientKind, pairedDeviceId }) => {
      // Only authenticated paired clients may flip host consent; local callers write settings directly.
      if (!pairedDeviceId) {
        throw Object.assign(
          new Error('Session search consent can only be changed by a paired client.'),
          { code: 'forbidden' }
        )
      }
      await runtime.setSessionSearchEnabled(params.enabled)
      console.warn(
        `[ai-vault-search] device ${pairedDeviceId} set indexing enabled=${params.enabled}`
      )
      return sessionSearchServiceStatus({}, sessionSearchTransportForClient(clientKind))
    }
  }),
  defineMethod({
    name: 'aiVault.resolveSessionTitles',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiVaultSessionTitlesParams,
    handler: (
      params,
      { runtime, signal }
    ): Promise<RpcResultByMethod['aiVault.resolveSessionTitles']> =>
      runtime.resolveAiVaultSessionTitles(params.requests, signal)
  }),
  defineMethod({
    name: 'aiVault.listSessions',
    permission: 'workspace',
    share: 'not-shared',
    // Transcripts live on the host that ran the agent, which is also where resume launches it.
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiVaultListSessionsParams,
    handler: async (
      params,
      { runtime, clientKind, clientCapabilities, signal }
    ): Promise<RpcResultByMethod['aiVault.listSessions']> => {
      await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
        runtime.parts.chatHost.ensureStructuredAgentSessionHost()
      )
      let result
      try {
        result = await runtime.listAiVaultSessions(
          {
            limit: params.unlimited ? undefined : params.limit,
            unlimited: params.unlimited,
            force: params.force,
            scopePaths: params.scopePaths,
            scopeOnly: params.scopeOnly,
            ...(params.scopeWorkspaceId ? { scopeWorkspaceId: params.scopeWorkspaceId } : {}),
            ...(params.scopeWorkspacePriorIds
              ? { scopeWorkspacePriorIds: params.scopeWorkspacePriorIds }
              : {}),
            ...(params.scopeWorkspaceSharesPath ? { scopeWorkspaceSharesPath: true } : {}),
            includeAntigravityIdeSessions: params.includeAntigravityIdeSessions,
            includeArchived: params.includeArchived
          },
          signal
        )
      } catch (error) {
        if (error instanceof Error) {
          error.message = describeAiVaultScanError(error.message)
          throw error
        }
        throw new Error(describeAiVaultScanError(String(error)))
      }
      // Web clients have no parent retagging, so stamp sessions with the runtime host they addressed.
      const projected = filterProjectedAiVaultSessionsByWorkspaceOwner(
        projectStructuredAiVaultSessions(
          result,
          (agent) =>
            clientOpensStructuredChatFromHistory({ clientKind, clientCapabilities }, agent),
          // Others keep a row per conversation: old Show more counts rows; plugin resume guards match by id.
          clientCapabilities?.includes(AI_VAULT_CHAT_ROWS_CLIENT_CAPABILITY) === true
        ),
        workspaceScopeOwnerFromListArgs(params),
        params.scopePaths
      )
      return conditionalAiVaultListResult(
        params.executionHostId
          ? restampAiVaultListResult(projected, params.executionHostId)
          : projected,
        params.unlimited ? undefined : params.afterFingerprint,
        params.force
      )
    }
  }),
  defineMethod({
    name: 'aiVault.prepareSessionResume',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiVaultPrepareSessionResumeParams,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['aiVault.prepareSessionResume']> => {
      if ('sourceChat' in params) {
        await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
        return prepareStructuredChatCliFork(params, (args) =>
          runtime.prepareAiVaultSessionResume(args)
        )
      }
      if ('copyCommandOnly' in params) {
        return withInstalledOpenCode2Command(params, { useRealCodexHome: false })
      }
      const args: AiVaultPrepareSessionResumeArgs = {
        agent: params.agent,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.fork ? { fork: true } : {}),
        ...(params.followSelectedAccount ? { followSelectedAccount: true } : {}),
        filePath: params.filePath,
        codexHome: params.codexHome,
        // This host owns the transcripts; never echo a client-supplied runtime/SSH owner stamp.
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
      if (!isWslUncPath(args.filePath)) {
        const ensureHost = () =>
          ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
            runtime.parts.chatHost.ensureStructuredAgentSessionHost()
          )
        await (args.codexHome === null && !args.fork
          ? tryEnsureStructuredAgentSessionHostForResume(ensureHost)
          : ensureHost())
        assertLegacyAiVaultResumeAllowed(args)
      }
      const copied = await copyStructuredChatConversation(args)
      if (copied) {
        return copied
      }
      await prepareAntigravitySlotTerminalResume(args)
      return withInstalledOpenCode2Command(args, await runtime.prepareAiVaultSessionResume(args))
    }
  }),
  defineMethod({
    name: 'aiVault.prepareSessionHandoff',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultPrepareSessionHandoffParams,
    handler: (params) => writeAiVaultSessionHandoffSnapshot(params)
  }),
  defineMethod({
    name: 'aiVault.prepareSessionHandoffPrompt',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AiVaultPrepareSessionHandoffPromptParams,
    handler: (params) => prepareAiVaultSessionHandoffPrompts(params)
  }),
  defineMethod({
    name: 'aiVault.deleteSession',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AiVaultDeleteSessionParams,
    handler: async (params, { runtime }) => {
      const hostFailed = hasAppEnvironment()
        ? await ensureAntigravitySlotDeleteOwnership(params, () =>
            ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
              runtime.parts.chatHost.ensureStructuredAgentSessionHost()
            )
          )
        : null
      return hostFailed ?? runtime.deleteAiVaultSession(params)
    }
  })
]
