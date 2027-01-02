import {
  SHARE_BY_ENVELOPE_SESSION,
  SHARE_BY_SESSION
} from '#shared/bots/sharing/bot-share-rpc-methods'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD } from '../structured-agent-session-cancel-method'
import { STRUCTURED_AGENT_SESSION_MCP_METHODS } from './catalog/structured-agent-session-mcp'
import { STRUCTURED_AGENT_SESSION_MCP_APP_METHODS } from './catalog/structured-agent-session-mcp-app'
import { STRUCTURED_AGENT_SESSION_AUTO_REVIEW_METHODS } from './conversation/structured-agent-session-auto-review-approval'
import { STRUCTURED_AGENT_SESSION_ACCOUNT_USAGE_METHODS } from './catalog/structured-agent-session-account-usage'
import { STRUCTURED_AGENT_SESSION_SIGN_IN_ENV_METHODS } from './catalog/structured-agent-session-sign-in-env'
import { STRUCTURED_AGENT_SESSION_USAGE_LIMIT_CONTINUE_METHODS } from './catalog/structured-agent-session-usage-limit-continue'
import { STRUCTURED_AGENT_SESSION_SKIP_ASYNC_QUESTIONS_METHODS } from './conversation/structured-agent-session-skip-async-questions'
import { STRUCTURED_AGENT_SESSION_CLOSE_METHOD } from './conversation/structured-agent-session-close-method'
import { STRUCTURED_AGENT_SESSION_DELETE_METHOD } from './conversation/structured-agent-session-delete-method'
import { STRUCTURED_AGENT_SESSION_SUBSCRIBE_METHOD } from './subscriptions/structured-agent-session-subscribe-method'
import { STRUCTURED_AGENT_SESSION_LIVE_TEXT_SHOWN_METHOD } from './subscriptions/structured-agent-session-live-text-shown-method'
import {
  clientReadsCurrentRequests,
  STRUCTURED_AGENT_SESSION_CURRENT_REQUESTS_METHODS
} from './conversation/structured-agent-session-current-requests'
import { clientSupportsSnapshotCatchUp } from './history/structured-agent-session-history-capability'
import { projectBackgroundTaskHistory } from './history/structured-agent-session-background-task-capability'
import { projectTurnItemHistory } from './history/structured-agent-session-turn-item-capability'
import { defineMethod } from '../../core'
import { callerListIn } from '../../../session-tabs/person/person-workspace-target'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  ensureStructuredHostInstalled as ensureHostInstalled,
  requireInstalledStructuredHost as requireInstalledHost,
  requireStructuredCapability,
  requireStructuredCleanupHost,
  requireStructuredSessionHost as requireSessionHost,
  structuredCallerFor as callerFor
} from './creation/structured-agent-session-gate'
import {
  handleStructuredAgentSessionCreate,
  handleStructuredAgentSessionCreateSupport,
  attachClientSuppliedLocation
} from './creation/structured-agent-session-create-handler'
import { STRUCTURED_AGENT_SESSION_HOLD_METHODS } from './conversation/structured-agent-session-hold'
import { STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS } from './conversation/structured-agent-session-prompt-response'
import { STRUCTURED_AGENT_SESSION_REVEAL_METHODS } from './conversation/structured-agent-session-reveal'
import { STRUCTURED_AGENT_SESSION_REGENERATE_NAME_METHODS } from './conversation/structured-agent-session-regenerate-name'
import { STRUCTURED_AGENT_SESSION_RENAME_METHODS } from './conversation/structured-agent-session-rename'
import { STRUCTURED_AGENT_SESSION_QUEUED_METHODS } from './conversation/structured-agent-session-queued-methods'
import { STRUCTURED_AGENT_SESSION_RESTART_RESUME_METHODS } from './conversation/structured-agent-session-restart-resume'
import { STRUCTURED_AGENT_SESSION_STATUS_METHODS } from './subscriptions/structured-agent-session-status-stream'
import { structuredAgentSessionSubscriptionBase as subscriptionBaseFor } from './subscriptions/structured-agent-session-subscription-id'
import { STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS } from './subscriptions/structured-agent-session-turn-completion-stream'
import { STRUCTURED_AGENT_SESSION_THREAD_GOAL_METHODS } from './conversation/structured-agent-session-thread-goal'
import { STRUCTURED_AGENT_SESSION_CONVERSATION_OUTLINE_METHODS } from './history/structured-agent-session-conversation-outline'
import { STRUCTURED_AGENT_SESSION_ITEM_METHODS } from './history/structured-agent-session-item'
import { STRUCTURED_AGENT_SESSION_BACKGROUND_COMMAND_METHODS } from './history/structured-agent-session-background-command'
import { STRUCTURED_AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHODS } from './history/structured-agent-session-workflow-agent-transcript'
import { STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS } from './identity/structured-agent-session-tool-caller'
import { STRUCTURED_AGENT_SESSION_SEND_RECORDED_METHODS } from './history/structured-agent-session-send-recorded'
import { STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS } from './catalog/structured-agent-session-options-read'
import {
  AttachParams,
  ConversationCommandParams,
  CreateParams,
  CreateSupportParams,
  FindParams,
  HistoryParams,
  RewindCheckpointParams,
  RewindParams,
  SendParams,
  SleepWorkspaceParams,
  UnsubscribeParams
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import { sendStructuredAgentSessionForClient } from './conversation/structured-agent-session-send-compatibility'
import { runConversationCommandForClient } from './conversation/structured-agent-session-conversation-command'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { refusingStructuredAgentSessionCreatesClosedFirst } from './creation/structured-agent-session-close-before-create'
import * as queuedImages from './attachments/structured-agent-session-queued-image-capability'
import { projectReceiptDeviceHistory } from './subscriptions/structured-agent-session-receipt-devices'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'

export const STRUCTURED_AGENT_SESSION_METHODS = [
  defineMethod({
    name: 'agentSession.rewind',
    permission: 'workspace',
    share: 'not-shared',
    // "Rewind to here"; phones offer it only where AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY says so.
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: RewindParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.rewind']> => {
      requireStructuredCapability(ctx)
      await ensureHostInstalled(ctx)
      return requireSessionHost(ctx, params.envelope.sessionId).mutations.rewind(
        callerFor(ctx),
        params
      )
    }
  }),
  defineMethod({
    name: 'agentSession.rewindCheckpoint',
    permission: 'workspace',
    share: 'not-shared',
    // File-checkpoint availability for "Rewind files too"; gated on AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: RewindCheckpointParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.rewindCheckpoint']> => {
      requireStructuredCapability(ctx)
      await ensureHostInstalled(ctx)
      return requireSessionHost(ctx, params.sessionId).checkRewindCheckpoint(
        params.sessionId,
        params.itemId,
        ctx.signal
      )
    }
  }),
  defineMethod({
    name: 'agentSession.changesSince',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: RewindCheckpointParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.changesSince']> => {
      requireStructuredCapability(ctx)
      await ensureHostInstalled(ctx)
      return requireSessionHost(ctx, params.sessionId).changesSince(params.sessionId, params.itemId)
    }
  }),
  defineMethod({
    name: 'agentSession.conversationCommand',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: ConversationCommandParams,
    handler: runConversationCommandForClient
  }),
  defineMethod({
    name: 'agentSession.createSupport',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CreateSupportParams,
    handler: handleStructuredAgentSessionCreateSupport
  }),
  defineLayoutWriteMethod({
    name: 'agentSession.create',
    requires: ['accounts'],
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: CreateParams,
    handler: refusingStructuredAgentSessionCreatesClosedFirst(handleStructuredAgentSessionCreate)
  }),
  defineMethod({
    name: 'agentSession.ensure',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: AttachParams,
    handler: async (params, ctx) => attachClientSuppliedLocation(params, ctx)
  }),
  defineMethod({
    name: 'agentSession.send',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: SendParams,
    handler: sendStructuredAgentSessionForClient
  }),
  STRUCTURED_AGENT_SESSION_CANCEL_METHOD,
  ...STRUCTURED_AGENT_SESSION_QUEUED_METHODS,
  STRUCTURED_AGENT_SESSION_CLOSE_METHOD,
  STRUCTURED_AGENT_SESSION_DELETE_METHOD,
  defineLayoutWriteMethod({
    name: 'agentSession.sleepWorkspace',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: SleepWorkspaceParams,
    handler: async (params, ctx) => {
      requireStructuredCapability(ctx)
      // A teammate sleeps their own list's chats in their agent's Home; the owner sleeps them all.
      const list = callerListIn(
        ctx.runtime.parts.bots.records.list(),
        params.workspaceId,
        ctx.callerScope
      )
      const member =
        list === 'host'
          ? undefined
          : (sessionId: string) => ctx.runtime.parts.chats.chatTabPerson(sessionId) === list
      if (params.markAsleep) {
        return (await requireInstalledHost(ctx)).sleepWorkspace(
          params.workspaceId,
          true,
          undefined,
          member
        )
      }
      const installed = getStructuredAgentSessionHost()
      if (installed) {
        return installed.sleepWorkspace(params.workspaceId, params.markAsleep, undefined, member)
      }
      let store: Awaited<ReturnType<typeof ctx.runtime.parts.host.openAgentSessionRecordStore>>
      try {
        store = await ctx.runtime.parts.host.openAgentSessionRecordStore()
      } catch (error) {
        const appeared = getStructuredAgentSessionHost()
        if (appeared) {
          return appeared.sleepWorkspace(params.workspaceId, params.markAsleep, undefined, member)
        }
        console.warn('[agent-session] workspace sleep record inventory unavailable', error)
        return { stoppedSessionIds: [], failures: [{ reason: 'inventory-unavailable' }] }
      }
      const appeared = getStructuredAgentSessionHost()
      if (appeared) {
        return appeared.sleepWorkspace(params.workspaceId, params.markAsleep, undefined, member)
      }
      try {
        const records = store
          .listConversations()
          .filter(
            (record) =>
              record.location.workspaceId === params.workspaceId &&
              record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
              (member?.(record.sessionId) ?? true)
          )
        const stoppedSessionIds = records
          .filter((record) => record.neverStarted)
          .map((record) => record.sessionId)
        const failures = records
          .filter((record) => !record.neverStarted)
          .map((record) => ({ sessionId: record.sessionId, reason: 'stop-unverifiable' as const }))
        return failures.length > 0 ? { stoppedSessionIds, failures } : { stoppedSessionIds }
      } catch (error) {
        console.warn('[agent-session] workspace sleep record inventory failed', error)
        return { stoppedSessionIds: [], failures: [{ reason: 'inventory-unavailable' }] }
      }
    }
  }),
  ...STRUCTURED_AGENT_SESSION_PROMPT_RESPONSE_METHODS,
  defineMethod({
    name: 'agentSession.find',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    params: FindParams,
    handler: async (
      { sessionId, ...input },
      ctx
    ): Promise<RpcResultByMethod['agentSession.find']> => {
      const host = await requireInstalledHost(ctx, sessionId)
      const { findInStructuredAgentSession } =
        await import('../../../../native-chat/transcript-find/structured-agent-session-find')
      return findInStructuredAgentSession(
        await host.journalReads(sessionId),
        sessionId,
        input,
        ctx.signal
      )
    }
  }),
  defineMethod({
    name: 'agentSession.history',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: HistoryParams,
    handler: async (params, ctx): Promise<RpcResultByMethod['agentSession.history']> => {
      const host = await requireInstalledHost(ctx, params.sessionId)
      const readsCurrentRequests = clientReadsCurrentRequests(ctx)
      const scope = ctx.clientKind === 'mobile' && readsCurrentRequests ? 'own-agent' : undefined
      return projectReceiptDeviceHistory(
        projectTurnItemHistory(
          queuedImages.projectQueuedImageCardHistory(
            projectBackgroundTaskHistory(
              await host.history(
                params,
                scope,
                queuedImages.queuedImageHistoryReader(ctx),
                clientSupportsSnapshotCatchUp(ctx) && readsCurrentRequests
              ),
              ctx
            ),
            ctx
          ),
          ctx,
          host.reads.sessionAgent(params.sessionId)
        ),
        ctx
      )
    }
  }),
  STRUCTURED_AGENT_SESSION_SUBSCRIBE_METHOD,
  STRUCTURED_AGENT_SESSION_LIVE_TEXT_SHOWN_METHOD,
  defineMethod({
    name: 'agentSession.unsubscribe',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: UnsubscribeParams,
    handler: async (params, ctx) => {
      requireStructuredCleanupHost(ctx)
      const base = subscriptionBaseFor(ctx, params.sessionId)
      if (params.subscriptionId) {
        ctx.runtime.parts.events.subscriptions.cleanup(`${base}:${params.subscriptionId}`)
        return { unsubscribed: true }
      }
      ctx.runtime.parts.events.subscriptions.cleanup(base)
      ctx.runtime.parts.events.subscriptions.cleanupByPrefix(`${base}:`)
      return { unsubscribed: true }
    }
  }),
  ...STRUCTURED_AGENT_SESSION_HOLD_METHODS,
  ...STRUCTURED_AGENT_SESSION_REVEAL_METHODS,
  ...STRUCTURED_AGENT_SESSION_REGENERATE_NAME_METHODS,
  ...STRUCTURED_AGENT_SESSION_RENAME_METHODS,
  ...STRUCTURED_AGENT_SESSION_RESTART_RESUME_METHODS,
  ...STRUCTURED_AGENT_SESSION_USAGE_LIMIT_CONTINUE_METHODS,
  ...STRUCTURED_AGENT_SESSION_SKIP_ASYNC_QUESTIONS_METHODS,
  ...STRUCTURED_AGENT_SESSION_STATUS_METHODS,
  ...STRUCTURED_AGENT_SESSION_TURN_COMPLETION_METHODS,
  ...STRUCTURED_AGENT_SESSION_THREAD_GOAL_METHODS,
  ...STRUCTURED_AGENT_SESSION_CONVERSATION_OUTLINE_METHODS,
  ...STRUCTURED_AGENT_SESSION_ITEM_METHODS,
  ...STRUCTURED_AGENT_SESSION_BACKGROUND_COMMAND_METHODS,
  ...STRUCTURED_AGENT_SESSION_WORKFLOW_AGENT_TRANSCRIPT_METHODS,
  ...STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS,
  ...STRUCTURED_AGENT_SESSION_SEND_RECORDED_METHODS,
  ...STRUCTURED_AGENT_SESSION_CURRENT_REQUESTS_METHODS,
  ...STRUCTURED_AGENT_SESSION_ACCOUNT_USAGE_METHODS,
  ...STRUCTURED_AGENT_SESSION_SIGN_IN_ENV_METHODS,
  ...STRUCTURED_AGENT_SESSION_MCP_METHODS,
  ...STRUCTURED_AGENT_SESSION_MCP_APP_METHODS,
  ...STRUCTURED_AGENT_SESSION_AUTO_REVIEW_METHODS,
  ...STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS
]
