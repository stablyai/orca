import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as z from 'zod'
import { AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS } from '../../../../../src/shared/agent-session/conversation-context/agent-session-conversation-command'
import {
  AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY,
  AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY
} from '../../../../../src/shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionRewindCheckpointAvailability } from '../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind'
import {
  agentSessionRewindReasonNotice,
  createAgentSessionRewindHook,
  queuedMessagesBlockRewind,
  type AgentSessionRewindInput,
  type AgentSessionRewindSendOutcome
} from '../../../../../src/shared/agent-session/lifecycle/rewind/agent-session-rewind-request'
import { isBotGroupMemberSession } from '../../../../../src/shared/bots/groups/bot-group'
import type { MobileNativeChatRewindUnavailable } from '../transcript/message-actions/mobile-native-chat-rewind-context'
import type { StructuredAgentSessionState } from '../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import { actionableStructuredPrompts } from '../input/prompts/mobile-structured-actionable-prompt'
import { useRouteRelaysCapability } from '../../../worktree/execution-hosts/workspace-server-context'
import { sayMobileNativeChatRewind } from '../history/mobile-native-chat-rewind-copy'
import type { MobileNativeChatSendOutcome } from '../composer/delivery/mobile-native-chat-send'
import { requestStructuredAgentSessionMutation } from './mobile-structured-agent-session-rpc'
import { returnMobileNativeChatMessageToComposer } from '../composer/delivery/mobile-native-chat-message-hand-back'
import type { useMobileStructuredAgentOptions } from '../input/session-options/use-mobile-structured-agent-options'
import type { MobileStructuredAgentSessionArgs } from './mobile-structured-agent-session-contract'
import type { MobileStructuredBackgroundTasks } from '../input/tasks/use-mobile-structured-background-tasks'
import type { MobileStructuredSendsOut } from '../composer/delivery/use-mobile-structured-stop-offer'
import { tuiAgentDisplayName } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'

const rewindCheckpointSchema = z.discriminatedUnion('canRestoreFiles', [
  z.looseObject({ canRestoreFiles: z.literal(true) }),
  z.looseObject({
    canRestoreFiles: z.literal(false),
    reason: z.enum([
      'unsupported',
      'non-git',
      'no-checkpoint',
      'capture-failed',
      'workspace-busy',
      'folder-changed',
      'folder-unverified',
      'checkpoint-unavailable'
    ])
  })
])

const rewindCheckpointRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-session.rewind-checkpoint-or-skip',
    method: 'agentSession.rewindCheckpoint',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('agent-session-rewind-checkpoint', rewindCheckpointSchema)
  })
)

const useAgentSessionRewind = createAgentSessionRewindHook(
  { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState },
  (notice, left) => sayMobileNativeChatRewind(notice, undefined, left)
)
const presentation = () => () => true

/** Desktop's "Rewind to here" for a phone chat, and the chat's send held while a rewind settles. */
export function useMobileStructuredAgentRewind<A extends unknown[]>(
  args: Pick<
    MobileStructuredAgentSessionArgs,
    | 'client'
    | 'sessionId'
    | 'sourceIdentity'
    | 'enabled'
    | 'connected'
    | 'hostSupport'
    | 'agent'
    | 'composerScopeKey'
  > & {
    onSendError: (text: string) => void
    state: StructuredAgentSessionState
    stateRef: { readonly current: StructuredAgentSessionState }
    options: Pick<
      ReturnType<typeof useMobileStructuredAgentOptions>,
      'rewindSupport' | 'rewindBlockedReason'
    >
    turnId: string | null
    backgroundTasks: MobileStructuredBackgroundTasks
    sendsOut: MobileStructuredSendsOut
    commandPendingRef: { readonly current: boolean }
    queuedMessages: Parameters<typeof queuedMessagesBlockRewind>[0]
    send: (...input: A) => Promise<MobileNativeChatSendOutcome>
  }
) {
  const { client, composerScopeKey, onSendError: notify, sessionId, state, stateRef } = args
  const { sourceIdentity } = args
  const { connected } = args
  const enabled = args.enabled && connected
  const agentName = args.agent ? (tuiAgentDisplayName(args.agent) ?? args.agent) : undefined
  const { rewindSupport, rewindBlockedReason } = args.options
  const forwarded = useRouteRelaysCapability(AGENT_SESSION_PHONE_REWIND_RUNTIME_CAPABILITY)
  const filesForwarded = useRouteRelaysCapability(AGENT_SESSION_REWIND_FILES_RUNTIME_CAPABILITY)
  const offered = args.hostSupport?.phoneRewind === true && forwarded
  const supportsFileRewind = offered && args.hostSupport?.rewindFiles === true && filesForwarded
  const supportsJournalOnlyRewind = offered && args.hostSupport?.rewindJournalOnly === true
  // Desktop's busy facts.
  const blocked =
    args.turnId !== null ||
    args.backgroundTasks.view.isMonitoring ||
    actionableStructuredPrompts(state).length > 0 ||
    args.sendsOut.sending() ||
    args.commandPendingRef.current ||
    queuedMessagesBlockRewind(args.queuedMessages)
  const checkCheckpoint = useCallback(
    async (
      itemId: string,
      signal?: AbortSignal
    ): Promise<AgentSessionRewindCheckpointAvailability> => {
      if (!client || !sessionId || !enabled || !supportsFileRewind || signal?.aborted) {
        return { canRestoreFiles: false, reason: 'unsupported' }
      }
      const read = rewindCheckpointRead.interpret(
        await rewindCheckpointRead.request(
          client,
          { sessionId, itemId },
          signal ? { signal } : undefined
        )
      )
      return read.accepted
        ? read.value
        : { canRestoreFiles: false, reason: 'checkpoint-unavailable' }
    },
    [client, enabled, sessionId, supportsFileRewind]
  )
  const rewindSend = useCallback(
    async (fields: {
      itemId: string
      expectedEpoch: string
      restoreFiles?: boolean
    }): Promise<AgentSessionRewindSendOutcome> => {
      const fence = stateRef.current.fence
      if (!client || !sessionId || !enabled || fence === null) {
        return { kind: 'dropped' }
      }
      const { itemId, expectedEpoch, restoreFiles } = fields
      const result = await requestStructuredAgentSessionMutation({
        client,
        method: 'agentSession.rewind',
        fingerprintMethod: 'agentSession.rewind',
        sessionId,
        expectedRuntimeFence: fence,
        fields: {
          itemId,
          expectedEpoch,
          ...(supportsFileRewind && restoreFiles !== undefined ? { restoreFiles } : {})
        },
        // The host may start an agent at rest before rewinding it, as it does for a command.
        timeoutMs: AGENT_SESSION_CONVERSATION_COMMAND_TIMEOUT_MS,
        ...(agentName ? { agentName } : {})
      })
      return result.status === 'accepted'
        ? { kind: 'done', value: result.value }
        : {
            kind: 'not-done',
            failure: result.status === 'unknown' ? { kind: 'unconfirmed' } : result.failure
          }
    },
    [agentName, client, enabled, sessionId, stateRef, supportsFileRewind]
  )
  const input = useMemo<AgentSessionRewindInput>(
    () => ({
      sessionId: sessionId ?? '',
      // One phone view moves between chats and hosts, where one session id can name a chat on each.
      conversationKey: JSON.stringify([sourceIdentity ?? null, sessionId]),
      capturePresentation: presentation,
      ...(composerScopeKey
        ? {
            returnToComposer: (itemId, message) =>
              returnMobileNativeChatMessageToComposer(
                composerScopeKey,
                `rewound-${itemId}`,
                message.blocks,
                message.skills
              )
          }
        : {}),
      // A dropped link (the app in the background) reads nothing, so a late reset isn't a failure.
      isVisible: connected,
      state,
      contextFloor: rewindSupport?.contextFloor,
      support: offered && enabled ? rewindSupport?.support : undefined,
      hostBlockedReason: rewindBlockedReason,
      blocked,
      ...(supportsFileRewind ? { checkCheckpoint } : {}),
      supportsJournalOnlyRewind,
      send: rewindSend,
      notify: { error: notify, message: notify }
    }),
    [
      blocked,
      checkCheckpoint,
      connected,
      composerScopeKey,
      enabled,
      notify,
      offered,
      rewindBlockedReason,
      rewindSend,
      rewindSupport,
      sessionId,
      sourceIdentity,
      state,
      supportsFileRewind,
      supportsJournalOnlyRewind
    ]
  )
  const { admitsSend, surface } = useAgentSessionRewind(input)
  const rewindUnavailable = useMemo<MobileNativeChatRewindUnavailable | null>(
    () =>
      surface
        ? null
        : isBotGroupMemberSession(sessionId)
          ? { kind: 'notice', notice: 'unsupported' }
          : !args.enabled || !connected
            ? { kind: 'notice', notice: 'unavailable' }
            : args.hostSupport != null && !offered
              ? { kind: 'host-update' }
              : {
                  kind: 'notice',
                  notice:
                    rewindSupport?.support.supported === false
                      ? agentSessionRewindReasonNotice(rewindSupport.support.reason)
                      : 'unavailable'
                },
    [args.enabled, args.hostSupport, connected, offered, rewindSupport, sessionId, surface]
  )
  const { send } = args
  const sendWithOutcome = useCallback(
    (...sent: A): Promise<MobileNativeChatSendOutcome> =>
      admitsSend() ? send(...sent) : Promise.resolve('rejected'),
    [admitsSend, send]
  )
  return { rewind: surface, rewindUnavailable, sendWithOutcome }
}
