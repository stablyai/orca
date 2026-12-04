import {
  SHARE_BY_ENVELOPE_SESSION,
  SHARE_BY_SESSION
} from '../../../../../shared/bots/bot-share-rpc-methods'
import { STRUCTURED_AGENT_SESSION_CANCEL_METHOD } from '../structured-agent-session-cancel-method'
import { STRUCTURED_AGENT_SESSION_MCP_METHODS } from './catalog/structured-agent-session-mcp'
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
} from '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-continue-params'
import '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import '../../../../../shared/rpc-contract/structured-agent-session/structured-agent-session-queued-edit-params'
import { sendStructuredAgentSessionForClient } from './conversation/structured-agent-session-send-compatibility'
import { runConversationCommandForClient } from './conversation/structured-agent-session-conversation-command'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { refusingStructuredAgentSessionCreatesClosedFirst } from './creation/structured-agent-session-close-before-create'
import * as queuedImages from './attachments/structured-agent-session-queued-image-capability'
import { projectReceiptDeviceHistory } from './subscriptions/structured-agent-session-receipt-devices'

export const STRUCTURED_AGENT_SESSION_METHODS = [
  defineMethod({
    name: 'agentSession.rewind',
    permission: 'workspace',
    share: 'not-shared',
    params: RewindParams,
    handler: async (params, ctx) => {
      requireStructuredCapability(ctx)
      await ensureHostInstalled(ctx)
      return requireSessionHost(ctx, params.envelope.sessionId).rewind(callerFor(ctx), params)
    }
  }),
  defineMethod({
    name: 'agentSession.rewindCheckpoint',
    permission: 'workspace',
    share: 'not-shared',
    params: RewindCheckpointParams,
    handler: async (params, ctx) => {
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
    name: 'agentSession.conversationCommand',
    permission: 'workspace',
    share: 'not-shared',
    params: ConversationCommandParams,
    handler: runConversationCommandForClient
  }),
  defineMethod({
    name: 'agentSession.createSupport',
    permission: 'workspace',
    share: 'not-shared',
    params: CreateSupportParams,
    handler: handleStructuredAgentSessionCreateSupport
  }),
  defineLayoutWriteMethod({
    name: 'agentSession.create',
    requires: ['accounts'],
    permission: 'workspace',
    share: 'not-shared',
    params: CreateParams,
    handler: ORCA_LAYOUT_OWNER_IS_MAIN
      ? refusingStructuredAgentSessionCreatesClosedFirst(handleStructuredAgentSessionCreate)
      : handleStructuredAgentSessionCreate
  }),
  defineMethod({
    name: 'agentSession.ensure',
    permission: 'workspace',
    share: 'not-shared',
    params: AttachParams,
    handler: async (params, ctx) => attachClientSuppliedLocation(params, ctx)
  }),
  defineMethod({
    name: 'agentSession.send',
    permission: 'workspace',
    share: SHARE_BY_ENVELOPE_SESSION,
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
    params: SleepWorkspaceParams,
    handler: async (params, ctx) => {
      requireStructuredCapability(ctx)
      // A teammate sleeps their own list's chats in their agent's Home; the owner sleeps them all.
      const list = callerListIn(ctx.runtime.bots.list(), params.workspaceId, ctx.callerScope)
      const member =
        list === 'host'
          ? undefined
          : (sessionId: string) => ctx.runtime.chatTabPerson(sessionId) === list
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
      let store: Awaited<ReturnType<typeof ctx.runtime.openAgentSessionRecordStore>>
      try {
        store = await ctx.runtime.openAgentSessionRecordStore()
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
    params: FindParams,
    handler: async ({ sessionId, ...input }, ctx) => {
      const host = await requireInstalledHost(ctx, sessionId)
      const [
        { findInStructuredAgentSession },
        { findBotRequestsAsShown },
        { readBotRequestAdmission }
      ] = await Promise.all([
        import('../../../../native-chat/transcript-find/structured-agent-session-find'),
        import('../../../../native-chat/transcript-find/bot-request-find-texts'),
        import('../bots-request-outcome')
      ])
      // A request another bot sent counts as the chat shows it: without Orca's notes once confirmed.
      const reads = findBotRequestsAsShown(await host.journalReads(sessionId), sessionId, (id) => {
        try {
          return readBotRequestAdmission(ctx.runtime.getOrchestrationDb(), id)
        } catch {
          return null
        }
      })
      return findInStructuredAgentSession(reads, sessionId, input, ctx.signal)
    }
  }),
  defineMethod({
    name: 'agentSession.history',
    permission: 'workspace',
    share: SHARE_BY_SESSION,
    params: HistoryParams,
    handler: async (params, ctx) => {
      const host = await requireInstalledHost(ctx, params.sessionId)
      return projectReceiptDeviceHistory(
        projectTurnItemHistory(
          queuedImages.projectQueuedImageCardHistory(
            projectBackgroundTaskHistory(
              await host.history(
                params,
                undefined,
                queuedImages.queuedImageHistoryReader(ctx),
                clientSupportsSnapshotCatchUp(ctx) && clientReadsCurrentRequests(ctx)
              ),
              ctx
            ),
            ctx
          ),
          ctx,
          host.sessionAgent(params.sessionId)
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
    params: UnsubscribeParams,
    handler: async (params, ctx) => {
      requireStructuredCleanupHost(ctx)
      const base = subscriptionBaseFor(ctx, params.sessionId)
      if (params.subscriptionId) {
        ctx.runtime.cleanupSubscription(`${base}:${params.subscriptionId}`)
        return { unsubscribed: true }
      }
      ctx.runtime.cleanupSubscription(base)
      ctx.runtime.cleanupSubscriptionsByPrefix(`${base}:`)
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
  ...STRUCTURED_AGENT_SESSION_TOOL_CALLER_METHODS,
  ...STRUCTURED_AGENT_SESSION_SEND_RECORDED_METHODS,
  ...STRUCTURED_AGENT_SESSION_CURRENT_REQUESTS_METHODS,
  ...STRUCTURED_AGENT_SESSION_ACCOUNT_USAGE_METHODS,
  ...STRUCTURED_AGENT_SESSION_SIGN_IN_ENV_METHODS,
  ...STRUCTURED_AGENT_SESSION_MCP_METHODS,
  ...STRUCTURED_AGENT_SESSION_AUTO_REVIEW_METHODS,
  ...STRUCTURED_AGENT_SESSION_OPTIONS_READ_METHODS
]
