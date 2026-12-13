// Every `agentSession.*` method with valid params, as tables the suites iterate. Adding a method
// means adding it to exactly one of these.

import '../protocol/structured-agent-session-rpc.test-fixture'
import {
  attachParams,
  envelope,
  sendParams,
  SESSION
} from '../protocol/structured-agent-session-rpc-client.test-fixture'
import { computeAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'

/** Stops or retires work the caller already owns; none of these builds a host. */
export const CLEANUP_METHODS = [
  {
    method: 'agentSession.close',
    params: { sessionId: SESSION },
    hostCall: 'close'
  },
  {
    method: 'agentSession.sleepWorkspace',
    params: { workspaceId: 'workspace-1' },
    hostCall: 'sleepWorkspace'
  },
  {
    method: 'agentSession.cancel',
    params: { envelope: envelope(), turnId: 'turn-1' },
    hostCall: 'cancel'
  },
  // A no-op kept for older clients: it answers without reaching the host.
  {
    method: 'agentSession.release',
    params: { sessionId: SESSION, holderId: 'surface-1' },
    hostCall: null,
    result: { released: true }
  },
  {
    method: 'agentSession.unsubscribe',
    params: { sessionId: SESSION },
    hostCall: null,
    result: { unsubscribed: true }
  }
] as const

/** Starts, extends, retains or reads work. */
export const WORK_METHODS = [
  { method: 'agentSession.createSupport', params: { worktree: 'id:workspace-1', agent: 'codex' } },
  {
    method: 'agentSession.create',
    params: {
      envelope: envelope({
        expectedRuntimeFence: null,
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.create',
          sessionId: SESSION,
          fields: { worktree: 'id:workspace-1', agent: 'codex' }
        })
      }),
      worktree: 'id:workspace-1',
      agent: 'codex'
    }
  },
  { method: 'agentSession.ensure', params: attachParams() },
  { method: 'agentSession.send', params: sendParams() },
  {
    method: 'agentSession.queuedMessageGuide',
    params: {
      envelope: envelope(),
      messageId: 'queued-1',
      expectedRowRevision: 0,
      expectedBodyFingerprint: 'a'.repeat(64),
      expectedTurnId: 'turn-1'
    }
  },
  {
    method: 'agentSession.queuedMessageSend',
    params: { envelope: envelope(), messageId: 'queued-1' }
  },
  {
    method: 'agentSession.queuedMessageDelete',
    params: { envelope: envelope(), messageId: 'queued-1' }
  },
  {
    method: 'agentSession.queuedMessageMove',
    params: { envelope: envelope(), messageId: 'queued-1', beforeMessageId: null }
  },
  { method: 'agentSession.queuedMessagesResume', params: { envelope: envelope() } },
  {
    method: 'agentSession.rewind',
    params: { envelope: envelope(), itemId: 'chosen', expectedEpoch: 'epoch' }
  },
  {
    method: 'agentSession.respondToApproval',
    params: { envelope: envelope(), itemId: 'item-1', expectedRevision: 1, optionId: 'allow' }
  },
  {
    method: 'agentSession.respondToQuestion',
    params: { envelope: envelope(), itemId: 'item-1', expectedRevision: 1, optionId: 'yes' }
  },
  {
    method: 'agentSession.setOption',
    params: { envelope: envelope(), key: 'model', value: 'gpt-live' }
  },
  {
    method: 'agentSession.threadGoal',
    params: { envelope: envelope(), change: { kind: 'clear' } }
  },
  { method: 'agentSession.handoffStatus', params: { sessionId: SESSION } },
  { method: 'agentSession.options', params: { sessionId: SESSION } },
  { method: 'agentSession.modelCatalog', params: { agent: 'codex', sessionId: SESSION } },
  { method: 'agentSession.history', params: { sessionId: SESSION, direction: 'tail' } },
  { method: 'agentSession.find', params: { sessionId: SESSION, query: 'needle' } },
  { method: 'agentSession.conversationOutline', params: { sessionId: SESSION } },
  { method: 'agentSession.item', params: { sessionId: SESSION, itemId: 'item-1' } },
  {
    method: 'agentSession.backgroundCommand',
    params: {
      sessionId: SESSION,
      childWorkId: 'child-1',
      invocation: { invocationId: 'run-1', generation: 1 }
    }
  },
  { method: 'agentSession.subscribe', params: { sessionId: SESSION } },
  { method: 'agentSession.hold', params: { sessionId: SESSION, holderId: 'surface-1' } },
  { method: 'agentSession.reveal', params: { sessionId: SESSION } },
  { method: 'agentSession.regenerateName', params: { sessionId: SESSION } },
  { method: 'agentSession.rename', params: { sessionId: SESSION, name: 'Release notes' } },
  { method: 'agentSession.subscribeStatus', params: null }
] as const
