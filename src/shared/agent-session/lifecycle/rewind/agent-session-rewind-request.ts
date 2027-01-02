import type * as React from 'react'
import {
  agentSessionRewindContextFloor,
  agentSessionRewindTargetIds
} from './agent-session-rewind-targets'
import { rowsBesideStreamedText } from '../../view/structured-agent-session-streamed-text-rows'
import { isBotGroupMemberSession } from '../../../bots/groups/bot-group'
import { nativeChatRewindOffered } from '../../../native-chat/transcript/turns/native-chat-rewind-eligibility'
import { withinAgentSessionRewindReplyDeadline } from './agent-session-rewind-reply-deadline'
import { perChatAgentSessionRewindGuards } from './agent-session-rewind-guards'
import type { AgentSessionRewindGuards } from './agent-session-rewind-guards'
import type { AgentSessionRewindPartlyRestored } from './agent-session-rewind'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../requests/agent-session-queued-message-wire'
import {
  agentSessionRewindFailureReason,
  agentSessionRewindReasonNotice,
  type AgentSessionRewindConfirmAnswer,
  type AgentSessionRewindInput,
  type AgentSessionRewindNotice,
  type AgentSessionRewindSendOutcome,
  type AgentSessionRewindSurface
} from './agent-session-rewind-request-types'

export {
  agentSessionRewindReasonNotice,
  type AgentSessionRewindConfirmAnswer,
  type AgentSessionRewindInput,
  type AgentSessionRewindNotice,
  type AgentSessionRewindSendOutcome,
  type AgentSessionRewindSurface
}

/** How long a confirmed rewind waits for its new conversation before letting go. */
const AGENT_SESSION_REWIND_RESET_TIMEOUT_MS = 120_000

/** What guards, waits and every "does this chat still show" check go by. */
function conversationOf(input: AgentSessionRewindInput): string {
  return input.conversationKey ?? input.sessionId
}

/** Only a card that can still send itself blocks; the host keeps returned and paused ones through a rewind, and a
 *  Stop's or a restart's pause of a person's messages. A failed turn's pause would leave with the turn, and may be
 *  the only one that holds background work, whatever the queue shows, so these still block. */
export function queuedMessagesBlockRewind(
  messages:
    | readonly Pick<AgentSessionQueuedMessage, 'state' | 'paused' | 'queuePaused' | 'unattended'>[]
    | null,
  queuePause: AgentSessionQueuePause | null
): boolean {
  const pauseStays = queuePause !== null && queuePause.reason !== 'failed'
  return (
    messages?.some(
      ({ state, paused, queuePaused, unattended }) =>
        state === 'waiting' && !paused && !(pauseStays && queuePaused && !unattended)
    ) ?? false
  )
}

function blockedNotice(input: AgentSessionRewindInput): AgentSessionRewindNotice | null {
  // A group member's read-only composer cannot resend a discarded turn.
  if (isBotGroupMemberSession(input.sessionId)) {
    return 'unsupported'
  }
  if (input.hostBlockedReason) {
    return agentSessionRewindReasonNotice(input.hostBlockedReason)
  }
  if (input.support?.supported === false && !nativeChatRewindOffered(input.support)) {
    return agentSessionRewindReasonNotice(input.support.reason)
  }
  const { state } = input
  if (!input.support || !state.epoch || state.fence === null || state.status !== 'ready') {
    return 'unavailable'
  }
  return input.blocked ? 'busy' : null
}

/** Whether the message went back; read from the state the user confirmed against. */
function returnTargetToComposer(input: AgentSessionRewindInput, itemId: string): boolean {
  const target = input.state.items.find((item) => item.itemId === itemId)
  if (!input.returnToComposer || target?.body.kind !== 'message') {
    return false
  }
  input.returnToComposer(itemId, target.body)
  return true
}

/** One rewind flow for every client; React and the client's wording come in so mobile and desktop share the rules. */
export function createAgentSessionRewindHook(
  {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState
  }: Pick<
    typeof React,
    'useCallback' | 'useEffect' | 'useLayoutEffect' | 'useMemo' | 'useRef' | 'useState'
  >,
  say: (notice: AgentSessionRewindNotice, left?: AgentSessionRewindPartlyRestored) => string,
  guards?: AgentSessionRewindGuards
) {
  // A client that releases hidden views keeps guards outside the view; one view moving between chats keeps one per chat.
  const { useGuardRef, useGuardState }: AgentSessionRewindGuards =
    guards ?? perChatAgentSessionRewindGuards({ useCallback, useMemo, useState })
  const blockedReason = (input: AgentSessionRewindInput): string | null => {
    const notice = blockedNotice(input)
    return notice ? say(notice) : null
  }
  return function useAgentSessionRewind(input: AgentSessionRewindInput) {
    const active = useRef(false)
    const latest = useRef(input)
    useLayoutEffect(() => {
      latest.current = input
      active.current = true
      return () => {
        active.current = false
      }
    }, [input])
    // Reserve single-flight at the first click; only confirmed sending blocks other actions.
    // Both name their conversation: one phone view moves between chats, and another chat's rewind holds nothing here.
    const chat = conversationOf(input)
    const inFlight = useGuardRef<string | null>('in-flight', null, chat)
    const [sending, setSending] = useGuardState<string | null>('sending', null, chat)
    const [awaiting, setAwaiting] = useGuardState<{
      chat: string
      epoch: string
      sequence?: number
      isCurrent: () => boolean
    } | null>('awaiting', null, chat)
    // A view that remounted before history arrived knows no epoch yet: it holds until the reset is readable.
    const awaitingReset =
      awaiting?.chat === chat &&
      (input.state.epoch === null ||
        (awaiting.epoch === input.state.epoch &&
          (awaiting.sequence === undefined ||
            (input.state.cursor?.sequence ?? 0) < awaiting.sequence)))
    // A known epoch that shows the reset ends the wait, so a later unknown epoch never brings it back.
    const resetSeen = awaiting?.chat === chat && input.state.epoch !== null && !awaitingReset
    useEffect(() => {
      if (resetSeen) {
        setAwaiting(null)
      }
    }, [resetSeen, setAwaiting])
    // Hidden views stop reading; missing reset evidence while hidden is not a failure.
    const hiddenWhileAwaiting = useRef(false)
    useLayoutEffect(() => {
      hiddenWhileAwaiting.current ||= input.isVisible === false
    }, [input.isVisible])
    useEffect(() => {
      if (!awaitingReset) {
        return
      }
      hiddenWhileAwaiting.current = latest.current.isVisible === false
      const timer = setTimeout(() => {
        setAwaiting(null)
        if (!hiddenWhileAwaiting.current && awaiting?.isCurrent()) {
          latest.current.notify.error(say('timeout'))
        }
      }, AGENT_SESSION_REWIND_RESET_TIMEOUT_MS)
      return () => clearTimeout(timer)
    }, [awaiting, awaitingReset, setAwaiting])
    const pending = sending === chat || awaitingReset
    const disabledReason = pending ? say('pending') : blockedReason(input)
    const blockedRef = useGuardRef('blocked', false, chat)
    useLayoutEffect(() => {
      blockedRef.current = pending
    }, [blockedRef, pending])
    // The shown chat's guards, read with `latest` at a click; a request settles into the guards of the chat that issued it.
    const shown = useRef({ inFlight, blockedRef, setSending, setAwaiting })
    useLayoutEffect(() => {
      shown.current = { inFlight, blockedRef, setSending, setAwaiting }
    }, [inFlight, blockedRef, setSending, setAwaiting])

    const request = useCallback(
      async (itemId: string, confirm: () => Promise<AgentSessionRewindConfirmAnswer>) => {
        const captured = latest.current
        const issuing = conversationOf(captured)
        const own = shown.current
        if (
          own.inFlight.current === issuing ||
          own.blockedRef.current ||
          blockedReason(captured) ||
          !agentSessionRewindTargetIds(
            captured.state,
            Math.max(
              agentSessionRewindContextFloor(captured.state, captured.contextFloor),
              captured.support?.inheritedThrough ?? 0
            ),
            captured.support?.supported === true && captured.support.portable
          ).has(itemId)
        ) {
          return
        }
        const isCurrent = captured.capturePresentation()
        const expectedEpoch = captured.state.epoch!
        own.inFlight.current = issuing
        let keepBlocked = false
        try {
          const answer = await confirm()
          const confirmed = typeof answer === 'boolean' ? answer : answer.confirmed
          const restoreFiles =
            typeof answer === 'object' && answer.confirmed ? answer.restoreFiles : undefined
          const current = latest.current
          if (
            !confirmed ||
            !active.current ||
            !isCurrent() ||
            conversationOf(current) !== issuing
          ) {
            return
          }
          if (
            current.state.epoch !== expectedEpoch ||
            current.state.cursor?.sequence !== captured.state.cursor?.sequence
          ) {
            current.notify.error(say('stale-epoch'))
            return
          }
          const blocked = blockedReason(current)
          if (blocked) {
            current.notify.error(blocked)
            return
          }
          own.blockedRef.current = true
          own.setSending(issuing)
          const outcome = await withinAgentSessionRewindReplyDeadline(
            current.send({
              itemId,
              expectedEpoch,
              ...(restoreFiles !== undefined ? { restoreFiles } : {})
            })
          )
          const reason =
            outcome.kind === 'not-done'
              ? agentSessionRewindFailureReason(outcome.failure)
              : undefined
          // Captured content belongs to the conversation even after its view closes.
          const returned =
            (outcome.kind === 'done' || reason === 'outcome-unknown') &&
            returnTargetToComposer(captured, itemId)
          // Only a known epoch of this chat shows the reset; another chat's, or none yet, proves nothing.
          const seen = conversationOf(latest.current) === issuing ? latest.current.state : null
          const reset = seen?.epoch != null && seen.epoch !== expectedEpoch
          // Awaiting the reset is the conversation's, set even if this view was released or moved on meanwhile, so
          // whatever shows it next still refuses sends into the conversation being replaced.
          if (outcome.kind === 'done') {
            const caughtUp =
              reset ||
              (outcome.value.sequence !== undefined &&
                seen?.epoch === expectedEpoch &&
                (seen.cursor?.sequence ?? 0) >= outcome.value.sequence)
            keepBlocked = !caughtUp
            own.setAwaiting(
              caughtUp
                ? null
                : {
                    chat: issuing,
                    epoch: expectedEpoch,
                    isCurrent,
                    ...(outcome.value.sequence !== undefined
                      ? { sequence: outcome.value.sequence }
                      : {})
                  }
            )
          }
          const left = outcome.kind === 'done' ? outcome.value.filesPartlyRestored : undefined
          if (left) {
            // The only word of where the replaced files are, so said even if this view moved on, and kept up.
            captured.notify.error(say('files-restore-partial-after-rewind', left), {
              duration: Infinity
            })
          }
          if (!active.current || !isCurrent() || conversationOf(latest.current) !== issuing) {
            return
          }
          if (returned) {
            latest.current.onMessageReturned?.()
          }
          if (outcome.kind === 'done') {
            if (restoreFiles === true && outcome.value.filesRestored === false && !left) {
              latest.current.notify.error(
                say(
                  outcome.value.filesRollbackIncomplete
                    ? 'files-restore-partial-after-rewind'
                    : 'files-restore-failed-after-rewind'
                )
              )
            } else if (outcome.value.filesKeptOfUnknownAge) {
              latest.current.notify.message(say('files-kept-after-rewind'))
            }
            return
          }
          if (outcome.kind !== 'not-done' || reset) {
            return
          }
          latest.current.notify.error(
            reason === 'outcome-unknown' && captured.returnToComposer
              ? say('returned-unknown')
              : say(agentSessionRewindReasonNotice(reason))
          )
        } finally {
          if (own.inFlight.current === issuing) {
            own.inFlight.current = null
          }
          own.blockedRef.current = keepBlocked
          own.setSending((current) => (current === issuing ? null : current))
        }
      },
      []
    )
    /** Refuse sends during confirmed rewind and explain why. */
    const admitsSend = useCallback((): boolean => {
      if (shown.current.blockedRef.current) {
        latest.current.notify.message(say('pending'))
      }
      return !shown.current.blockedRef.current
    }, [])
    const offered =
      !isBotGroupMemberSession(input.sessionId) && nativeChatRewindOffered(input.support)
    // Targets and the floor read no reply text, so they hold while a reply streams.
    const items = rowsBesideStreamedText(input.state.items)
    const { submissions, epoch } = input.state
    const { contextFloor } = input
    const ownFloor = useMemo(
      () => agentSessionRewindContextFloor({ items, epoch }, contextFloor),
      [items, epoch, contextFloor]
    )
    // Outside the memo: every options answer is a new object, and the walk above reads all rows.
    const floor = Math.max(ownFloor, input.support?.inheritedThrough ?? 0)
    // Streaming rebuilds items per chunk; keep the set while its ids hold so row actions don't redraw.
    const heldTargets = useRef<ReadonlySet<string>>(new Set())
    const portable = input.support?.supported === true && input.support.portable === true
    const eligibleItemIds = useMemo(() => {
      const next = agentSessionRewindTargetIds({ items, submissions }, floor, portable)
      const held = heldTargets.current
      return next.size === held.size && [...next].every((id) => held.has(id)) ? held : next
    }, [floor, items, submissions, portable])
    useLayoutEffect(() => {
      heldTargets.current = eligibleItemIds
    }, [eligibleItemIds])
    const { checkCheckpoint } = input
    // Memoize row actions and omit them entirely for providers without rewind.
    const surface = useMemo<AgentSessionRewindSurface | undefined>(
      () =>
        offered
          ? {
              disabledReason,
              request,
              eligibleItemIds,
              ...(checkCheckpoint ? { checkCheckpoint } : {})
            }
          : undefined,
      [offered, disabledReason, request, eligibleItemIds, checkCheckpoint]
    )
    return { request, admitsSend, surface, disabledReason, pending, blockedRef }
  }
}
