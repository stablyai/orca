import type * as React from 'react'
import type { AgentSessionRewindResult, AgentSessionRewindSupport } from './agent-session-rewind'
import { AGENT_SESSION_REWIND_REASONS } from './agent-session-rewind-reasons'
import type { AgentSessionRewindReason } from './agent-session-rewind-reasons'
import {
  agentSessionRewindContextFloor,
  agentSessionRewindTargetIds
} from './agent-session-rewind-targets'
import type { AgentSessionWriteFailure } from '../../failures/agent-session-write-failure'
import type { StructuredAgentSessionState } from '../../view/live-read/structured-agent-session-reducer'
import type { AgentJournalMessageItem } from '../../journal/agent-session-journal-types'
import { rowsBesideStreamedText } from '../../view/structured-agent-session-streamed-text-rows'
import { nativeChatRewindOffered } from '../../../native-chat/transcript/turns/native-chat-rewind-eligibility'
import type { AgentJournalCursor } from '../../journal/agent-session-journal-identity'
import { withinAgentSessionRewindReplyDeadline } from './agent-session-rewind-reply-deadline'
import { perChatAgentSessionRewindGuards } from './agent-session-rewind-guards'
import type { AgentSessionRewindGuards } from './agent-session-rewind-guards'

/** How long a confirmed rewind waits for its new conversation before letting go. */
export const AGENT_SESSION_REWIND_RESET_TIMEOUT_MS = 120_000

/** Each sentence a rewind can show; every client words them in its own language. */
export type AgentSessionRewindNotice =
  | AgentSessionRewindReason
  | 'refused'
  | 'unavailable'
  | 'returned-unknown'
  | 'timeout'
  | 'pending'

export function agentSessionRewindReasonNotice(
  reason: string | undefined
): AgentSessionRewindNotice {
  return AGENT_SESSION_REWIND_REASONS.find((value) => value === reason) ?? 'refused'
}

export type AgentSessionRewindSendOutcome =
  | { kind: 'done'; value: AgentSessionRewindResult }
  | { kind: 'not-done'; failure: AgentSessionWriteFailure }
  /** Unavailable at entry, so nothing was dispatched. */
  | { kind: 'dropped' }

export type AgentSessionRewindInput = {
  sessionId: string
  /** Names the conversation where a session id alone does not (one id on two hosts); the session by default. */
  conversationKey?: string
  /** Captures the issuing view visit; the returned check says whether it still shows. */
  capturePresentation: () => () => boolean
  /** Puts the discarded message back after whatever is typed; absent where there is no composer. */
  returnToComposer?: (itemId: string, blocks: AgentJournalMessageItem['blocks']) => void
  /** Called once the discarded message is back in the composer. */
  onMessageReturned?: () => void
  /** Whether the view is shown, and so reading; absent means shown. */
  isVisible?: boolean
  state: StructuredAgentSessionState
  contextFloor?: AgentJournalCursor
  /** Undefined until the host has answered for the current runtime. */
  support: AgentSessionRewindSupport | undefined
  /** The host's in-doubt latch: disables the action, never sending. */
  hostBlockedReason?: AgentSessionRewindReason
  blocked: boolean
  send: (fields: {
    itemId: string
    expectedEpoch: string
  }) => Promise<AgentSessionRewindSendOutcome>
  notify: { error: (text: string) => void; message: (text: string) => void }
}

export type AgentSessionRewindSurface = {
  disabledReason: string | null
  eligibleItemIds: ReadonlySet<string>
  request: (itemId: string, confirm: () => Promise<boolean>) => Promise<void>
}

/** Which rewind check refused; `outcome-unknown` whenever nothing proves the rewind did not run. */
function rewindFailureReason(failure: AgentSessionWriteFailure): string | undefined {
  if (failure.kind === 'unconfirmed') {
    return 'outcome-unknown'
  }
  if (failure.kind === 'failed') {
    return undefined
  }
  if (failure.code === 'agent_session_operation_unknown') {
    return 'outcome-unknown'
  }
  if (failure.code === 'structured_agent_session_unsupported') {
    return 'unsupported'
  }
  return failure.details && 'rewindReason' in failure.details
    ? failure.details.rewindReason
    : undefined
}

/** What guards, waits and every "does this chat still show" check go by. */
function conversationOf(input: AgentSessionRewindInput): string {
  return input.conversationKey ?? input.sessionId
}

function blockedNotice(input: AgentSessionRewindInput): AgentSessionRewindNotice | null {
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
  input.returnToComposer(itemId, target.body.blocks)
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
  say: (notice: AgentSessionRewindNotice) => string,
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

    const request = useCallback(async (itemId: string, confirm: () => Promise<boolean>) => {
      const captured = latest.current
      const issuing = conversationOf(captured)
      const own = shown.current
      if (
        own.inFlight.current === issuing ||
        own.blockedRef.current ||
        blockedReason(captured) ||
        !agentSessionRewindTargetIds(
          { ...captured.state, support: captured.support },
          agentSessionRewindContextFloor(captured.state, captured.contextFloor)
        ).has(itemId)
      ) {
        return
      }
      const isCurrent = captured.capturePresentation()
      const expectedEpoch = captured.state.epoch!
      own.inFlight.current = issuing
      let keepBlocked = false
      try {
        const confirmed = await confirm()
        const current = latest.current
        if (!confirmed || !active.current || !isCurrent() || conversationOf(current) !== issuing) {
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
          current.send({ itemId, expectedEpoch })
        )
        const reason =
          outcome.kind === 'not-done' ? rewindFailureReason(outcome.failure) : undefined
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
        if (!active.current || !isCurrent() || conversationOf(latest.current) !== issuing) {
          return
        }
        if (returned) {
          latest.current.onMessageReturned?.()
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
    }, [])
    /** Refuse sends during confirmed rewind and explain why. */
    const admitsSend = useCallback((): boolean => {
      if (shown.current.blockedRef.current) {
        latest.current.notify.message(say('pending'))
      }
      return !shown.current.blockedRef.current
    }, [])
    const offered = nativeChatRewindOffered(input.support)
    // Targets and the floor read no reply text, so they hold while a reply streams.
    const items = rowsBesideStreamedText(input.state.items)
    const { submissions, epoch } = input.state
    const { contextFloor, support } = input
    const floor = useMemo(
      () => agentSessionRewindContextFloor({ items, epoch }, contextFloor),
      [items, epoch, contextFloor]
    )
    // Streaming rebuilds items per chunk; keep the set while its ids hold so row actions don't redraw.
    const heldTargets = useRef<ReadonlySet<string>>(new Set())
    const eligibleItemIds = useMemo(() => {
      const next = agentSessionRewindTargetIds({ items, submissions, support }, floor)
      const held = heldTargets.current
      return next.size === held.size && [...next].every((id) => held.has(id)) ? held : next
    }, [floor, items, submissions, support])
    useLayoutEffect(() => {
      heldTargets.current = eligibleItemIds
    }, [eligibleItemIds])
    // Memoize row actions and omit them entirely for providers without rewind.
    const surface = useMemo<AgentSessionRewindSurface | undefined>(
      () => (offered ? { disabledReason, request, eligibleItemIds } : undefined),
      [offered, disabledReason, request, eligibleItemIds]
    )
    return { request, admitsSend, surface, disabledReason, pending, blockedRef }
  }
}
