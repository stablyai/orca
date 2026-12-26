import { createContext, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import { agentSessionWriteNotDoneParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  latestNativeChatCompletedReply,
  type NativeChatCompletedReply
} from '#shared/native-chat/follow-ups/native-chat-completed-reply'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { completeNativeChatStructuredUserAction } from '../composer/submit/native-chat-structured-user-action'
import { useNativeChatPairedAsksShown } from '../mcp-apps/native-chat-mcp-app-chat'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { getStructuredAgentSessionPendingSends } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'

export type NativeChatFollowUpSource = NativeChatCompletedReply & { sessionId: string }

export type NativeChatFollowUps = {
  sessionId: string
  /** The one reply whose follow-ups draw as buttons. */
  reply: NativeChatCompletedReply | null
  ready: boolean
  send: (source: NativeChatFollowUpSource, prompt: string, hadFocus?: boolean) => void
}

export const NativeChatFollowUpsContext = createContext<NativeChatFollowUps | null>(null)

export type NativeChatFollowUpsInput = {
  pane: { agent: AgentType; sessionId: string }
  /** The chat takes no messages here, such as a group member's, whose composer says where to write. */
  readOnly: boolean
  transport: Pick<
    NativeChatStructuredComposerTransport,
    | 'send'
    | 'sendOut'
    | 'sendBlockedReason'
    | 'sessionPending'
    | 'onError'
    | 'onSubmitted'
    | 'runtime'
  >
  /** Takes the focus a pressed button gives up as it goes. */
  focusComposer: () => void
  controller: {
    /** The live tail's rows, never an older window's. */
    liveJournalItems: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
    latestTurn?: AgentSessionLatestTurn | null
    historyWindow: { shown: boolean }
    readCurrent: boolean
    isWorking: boolean
    prompts: readonly unknown[]
    pending: readonly unknown[]
    queuedMessages: { cards: readonly unknown[]; agentMail: readonly unknown[] }
  }
}

/** Sends a finished reply's follow-up as the person's next message, only while that reply is the
 *  newest thing in an idle chat. */
export function useNativeChatFollowUps(input: NativeChatFollowUpsInput): NativeChatFollowUps {
  const { controller, transport, readOnly } = input
  const { sessionId } = input.pane
  const asks = useNativeChatPairedAsksShown(sessionId)
  const { liveJournalItems, submissions, latestTurn } = controller
  // A running turn has no finished reply, so its streamed rows are never scanned.
  const settled = !controller.isWorking && !controller.historyWindow.shown && !readOnly
  const latestReply = useMemo(
    () =>
      settled ? latestNativeChatCompletedReply(liveJournalItems, submissions, latestTurn) : null,
    [latestTurn, liveJournalItems, settled, submissions]
  )
  const itemId = latestReply?.itemId
  const revision = latestReply?.revision
  const reply = useMemo(
    () => (itemId !== undefined && revision !== undefined ? { itemId, revision } : null),
    [itemId, revision]
  )
  const ready =
    controller.readCurrent &&
    !asks &&
    controller.prompts.length === 0 &&
    controller.pending.length === 0 &&
    controller.queuedMessages.cards.length === 0 &&
    controller.queuedMessages.agentMail.length === 0 &&
    !transport.sendOut &&
    !transport.sessionPending &&
    transport.sendBlockedReason === undefined
  const latest = useRef({ input, reply, ready })
  useLayoutEffect(() => {
    latest.current = { input, reply, ready }
  }, [input, ready, reply])
  const send = useCallback<NativeChatFollowUps['send']>((source, prompt, hadFocus = false) => {
    const { input, reply, ready } = latest.current
    const { transport } = input
    const { agent, sessionId } = input.pane
    if (
      !ready ||
      source.sessionId !== sessionId ||
      source.itemId !== reply?.itemId ||
      source.revision !== reply.revision ||
      // Read now: a send takes its entry at once and keeps it until the chat shows the message or
      // the host refuses it, so a second press, or an unconfirmed send, never makes another.
      getStructuredAgentSessionPendingSends(sessionId).length > 0
    ) {
      return
    }
    const refused = () =>
      transport.onError(agentSessionWriteNoticeText(agentSessionWriteNotDoneParts('composer-send')))
    transport.onError(null)
    // The composer's draft, attachments and quote are the person's own; this never came from them.
    const admission = transport.send(prompt, [], {
      callerKeepsText: true,
      onSettled: (outcome) => {
        // Another chat may hold this pane by now, and a late report would replace that chat's error.
        if (outcome === 'returned' && latest.current.input.pane.sessionId === sessionId) {
          refused()
        }
      }
    })
    if (admission === false) {
      refused()
      return
    }
    completeNativeChatStructuredUserAction(agent, transport, transport.onSubmitted)
    if (hadFocus) {
      input.focusComposer()
    }
  }, [])
  return useMemo(() => ({ sessionId, reply, ready, send }), [ready, reply, send, sessionId])
}
