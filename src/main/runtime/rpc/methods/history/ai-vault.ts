import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readStructuredConversationJournalPreviews } from '../../../../ai-vault/structured-conversation-journal-preview'
import { prepareStructuredChatCliFork } from '../../../../ai-vault/structured-sessions/structured-chat-cli-fork'
import { aiVaultOrchestrationChildSessionIds } from '../../../../ai-vault/structured-conversation-navigation'
import {
  requestedAiVaultSessionDepth,
  truncateAiVaultListResult
} from '../../../../../shared/ai-vault/scanning/ai-vault-session-depth'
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
import { defineMethod } from '../../core'

import { conditionalAiVaultListResult } from '../../../../ai-vault/listing/session-list-fingerprint'
import { restampAiVaultListResult } from '../../../../ai-vault/listing/session-list-results'
import { copyStructuredChatConversation } from '../../../../ai-vault/structured-sessions/structured-chat-conversation-copy'
import type { AiVaultPrepareSessionResumeArgs } from '../../../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import { hasAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { isWslUncPath } from '../../../../../shared/file-access/wsl-paths'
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

export const AI_VAULT_METHODS = [
  defineMethod({
    name: 'aiVault.searchSessions',
    requires: ['sessionSearch'],
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultSearchRequestSchema,
    handler: async (params, context) => {
      const transport = sessionSearchTransportForClient(context.clientKind)
      const search = (chatNamed?: AiVaultSearchNamedSession[]) =>
        searchSessionService(params, transport, undefined, { redact: false, chatNamed })
      // Suppress unowned journal hits before transport redaction strips source.filePath.
      return supportsStructuredAgentSessions(context)
        ? searchWithStructuredOwners(search, {
            query: params.titles === false ? undefined : params.query,
            ensureHost: () =>
              ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
                context.runtime.ensureStructuredAgentSessionHost()
              ),
            transport,
            opensChat: (agent) => clientOpensStructuredChatFromHistory(context, agent)
          })
        : finalizeUnprojectedSearchResponse(await search(), transport)
    }
  }),
  defineMethod({
    name: 'aiVault.searchStatus',
    requires: ['sessionSearch'],
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultSearchStatusRequestSchema,
    handler: (params, { clientKind }) =>
      sessionSearchServiceStatus(params, sessionSearchTransportForClient(clientKind))
  }),
  defineMethod({
    name: 'aiVault.setSearchEnabled',
    requires: ['sessionSearch'],
    permission: 'settings-write',
    share: 'not-shared',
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
    params: AiVaultSessionTitlesParams,
    handler: (params, { runtime, signal }) =>
      runtime.resolveAiVaultSessionTitles(params.requests, signal)
  }),
  defineMethod({
    name: 'aiVault.listSessions',
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultListSessionsParams,
    handler: async (params, { runtime, clientKind, clientCapabilities, signal }) => {
      await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
        runtime.ensureStructuredAgentSessionHost()
      )
      const selectedSessionId =
        params.executionHostId && params.selectedSessionId?.startsWith(`${params.executionHostId}:`)
          ? `${LOCAL_EXECUTION_HOST_ID}:${params.selectedSessionId.slice(params.executionHostId.length + 1)}`
          : params.selectedSessionId
      let result
      try {
        result = await runtime.listAiVaultSessions(
          {
            limit: params.unlimited ? undefined : params.limit,
            unlimited: params.unlimited,
            force: params.force,
            scopePaths: params.scopePaths,
            selectedSessionId,
            scopeOnly: params.scopeOnly,
            includeAntigravityIdeSessions: params.includeAntigravityIdeSessions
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
      const projected = projectStructuredAiVaultSessions(
        result,
        (agent) => clientOpensStructuredChatFromHistory({ clientKind, clientCapabilities }, agent),
        {
          includeStructuredSessions: params.includeStructuredSessions,
          ...(params.includeStructuredSessions
            ? {
                journalPreviews: await readStructuredConversationJournalPreviews(
                  getStructuredAgentSessionHost()?.deps.journalDatabase,
                  getStructuredAgentSessionHost()?.deps.store.listRecords() ?? []
                )
              }
            : {}),
          ...(params.includeStructuredSessions
            ? {
                childSessionIds: aiVaultOrchestrationChildSessionIds(() =>
                  runtime.getExistingOrchestrationDb()
                )
              }
            : {})
        }
      )
      const limited = params.includeStructuredSessions
        ? truncateAiVaultListResult(
            projected,
            requestedAiVaultSessionDepth(params),
            params.scopePaths,
            selectedSessionId
          )
        : projected
      return conditionalAiVaultListResult(
        params.executionHostId
          ? restampAiVaultListResult(limited, params.executionHostId)
          : limited,
        params.includeStructuredSessions
          ? (params.afterFingerprint ?? null)
          : params.unlimited
            ? undefined
            : params.afterFingerprint,
        params.force
      )
    }
  }),
  defineMethod({
    name: 'aiVault.prepareSessionResume',
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultPrepareSessionResumeParams,
    handler: async (params, { runtime }) => {
      if ('sourceChat' in params) {
        await runtime.ensureStructuredAgentSessionHost()
        return prepareStructuredChatCliFork(params, (args) =>
          runtime.prepareAiVaultSessionResume(args)
        )
      }
      const args: AiVaultPrepareSessionResumeArgs = {
        agent: params.agent,
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        ...(params.fork ? { fork: true } : {}),
        filePath: params.filePath,
        codexHome: params.codexHome,
        // This host owns the transcripts; never echo a client-supplied runtime/SSH owner stamp.
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
      if (!isWslUncPath(args.filePath)) {
        const ensureHost = () =>
          ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
            runtime.ensureStructuredAgentSessionHost()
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
      return runtime.prepareAiVaultSessionResume(args)
    }
  }),
  defineMethod({
    name: 'aiVault.prepareSessionHandoff',
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultPrepareSessionHandoffParams,
    handler: (params) => writeAiVaultSessionHandoffSnapshot(params)
  }),
  defineMethod({
    name: 'aiVault.prepareSessionHandoffPrompt',
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultPrepareSessionHandoffPromptParams,
    handler: (params) => prepareAiVaultSessionHandoffPrompts(params)
  }),
  defineMethod({
    name: 'aiVault.deleteSession',
    permission: 'workspace',
    share: 'not-shared',
    params: AiVaultDeleteSessionParams,
    handler: async (params, { runtime }) => {
      const hostFailed = hasAppEnvironment()
        ? await ensureAntigravitySlotDeleteOwnership(params, () =>
            ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
              runtime.ensureStructuredAgentSessionHost()
            )
          )
        : null
      return hostFailed ?? runtime.deleteAiVaultSession(params)
    }
  })
]
