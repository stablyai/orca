import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../src/shared/native-chat/native-chat-types'
import {
  mobileNativeChatMessageAgentId,
  mobileNativeChatSubagentEntries,
  mobileNativeChatSubagentHasDrawableRows
} from './transcript/projection/mobile-native-chat-subagent-scope'
import {
  SUBAGENT_TRANSCRIPT_IDLE,
  subagentTranscriptReducer,
  type SubagentTranscriptBinding,
  type SubagentTranscriptEvent,
  type SubagentTranscriptState
} from './subagent-transcript-request'
import type { MobileSessionSubagentLink } from '../use-mobile-session-subagent-link'
import type { StructuredAgentSubagentRoster } from '../../../../src/shared/agent-session/view/structured-agent-session-subagent-roster'

const EMPTY_ROWS: ReadonlyMap<string, readonly NativeChatMessage[]> = new Map()
const CONSUMED_LIMIT = 50
// Module-wide so a remount, which resets the reducer, cannot replay a route intent already handled.
const consumedIntents = new Set<string>()

function consumeIntent(intentId: string): void {
  consumedIntents.delete(intentId)
  consumedIntents.add(intentId)
  if (consumedIntents.size > CONSUMED_LIMIT) {
    consumedIntents.delete(consumedIntents.values().next().value ?? '')
  }
}

export type MobileNativeChatSubagentScopeArgs = {
  structured: boolean
  rows: ReadonlyMap<string, readonly NativeChatMessage[]> | undefined
  /** The host's retained names, for children named before the loaded window. */
  roster?: StructuredAgentSubagentRoster
  conversation: readonly NativeChatMessage[]
  /** The pane this chat shows, structured or not; null when it names none. */
  paneKey: string | null
  sessionKey: string
  epoch: string | null
  /** A ready live read, so a child absent from the rows is not still loading. */
  settled: boolean
  link: MobileSessionSubagentLink | undefined
  /** Asks for an older page; undefined unless one may be requested now. */
  loadEarlier?: () => void
  /** The last older page failed, so a search for a requested child cannot go on by itself. */
  historyFailed?: boolean
}

export type MobileNativeChatSubagentScope = {
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  /** Only children the sheet can draw. */
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
  open: ((agentId: string) => void) | null
  shownId: string | null
  close: () => void
}

/** The open-subagent sheet's state, held only by the transcript request reducer. */
export function useMobileNativeChatSubagentScope(
  args: MobileNativeChatSubagentScopeArgs
): MobileNativeChatSubagentScope {
  const { structured, paneKey, sessionKey, epoch, settled, link } = args
  const allRows = structured ? (args.rows ?? EMPTY_ROWS) : EMPTY_ROWS
  const entries = useMobileNativeChatSubagentEntries(args.conversation, allRows, args.roster)
  const rows = useDrawableRows(allRows, entries)
  const drawable = useMemo(() => new Set(rows.keys()), [rows])
  // Every named pane gets a binding: a terminal chat's pane holds no child rows, so its settled
  // empty read ends a tap aimed at it as unavailable instead of leaving it waiting.
  const binding = useMemo(
    (): SubagentTranscriptBinding | null =>
      paneKey !== null ? { paneKey, sessionKey, epoch } : null,
    [paneKey, sessionKey, epoch]
  )
  const rowsSettled = structured ? settled : true
  const [state, dispatch] = useReducer(subagentTranscriptReducer, SUBAGENT_TRANSCRIPT_IDLE)
  const request = link?.request ?? null

  // Fences first: they act on the last render's state, before this commit's request applies.
  useWaitingFence(state, paneKey, link?.shown ?? true, dispatch)
  useSupersededFence(state, request === null ? (link?.intentId ?? null) : null, dispatch)
  useWaitingHistorySearch(state, args, binding, drawable, dispatch)

  // A pane without a binding sends no rows, so leaving the open sheet's pane closes it here.
  const openPane = state.kind === 'open' ? state.binding.paneKey : null
  useEffect(() => {
    if (openPane !== null && paneKey !== openPane) {
      dispatch({ type: 'close' })
    }
  }, [openPane, paneKey])

  useEffect(() => {
    if (request && !consumedIntents.has(request.intentId)) {
      dispatch({ type: 'request', request })
    }
    // Re-sent with each request too, so a child already loaded here opens at once.
    if (binding) {
      dispatch({ type: 'rows', binding, drawable, settled: rowsSettled })
    }
  }, [request, binding, drawable, rowsSettled])

  const showUnavailable = link?.showUnavailable
  const toasted = useRef<string | null>(null)
  const consumedId =
    state.kind === 'open'
      ? state.intentId
      : state.kind === 'unavailable'
        ? state.request.intentId
        : null
  useEffect(() => {
    if (consumedId !== null) {
      consumeIntent(consumedId)
    }
    if (state.kind !== 'unavailable') {
      return
    }
    const { intentId } = state.request
    if (toasted.current !== intentId) {
      toasted.current = intentId
      showUnavailable?.()
    }
    // Acknowledge even when no toast host showed it, so in-chat taps are never blocked.
    dispatch({ type: 'acknowledge', intentId })
  }, [consumedId, showUnavailable, state])

  const open = useCallback(
    (agentId: string) => {
      if (structured && binding && drawable.has(agentId)) {
        dispatch({ type: 'open', childId: agentId, binding })
      }
    },
    [structured, binding, drawable]
  )
  const close = useCallback(() => dispatch({ type: 'close' }), [])
  const shownId = state.kind === 'open' ? state.childId : null
  // Stable across renders that change none of these, so the open context keeps its identity.
  return useMemo(
    () => ({ entries, rows, open: structured ? open : null, close, shownId }),
    [entries, rows, structured, open, close, shownId]
  )
}

// Older pages a requested child is looked for in before it is called unavailable.
const MAX_SEARCH_PAGES = 10

/** Pages back for a requested child older than the loaded window, a bounded number of times;
 *  the last search ends it as unavailable instead of leaving it waiting. */
function useWaitingHistorySearch(
  state: SubagentTranscriptState,
  older: Pick<MobileNativeChatSubagentScopeArgs, 'loadEarlier' | 'historyFailed'>,
  binding: SubagentTranscriptBinding | null,
  drawable: ReadonlySet<string>,
  dispatch: React.Dispatch<SubagentTranscriptEvent>
): void {
  const searched = useRef<{ intentId: string; pages: number } | null>(null)
  const waiting = state.kind === 'waiting' ? state.request : null
  const targetsPane =
    waiting !== null && binding !== null && (waiting.paneKey ?? binding.paneKey) === binding.paneKey
  const waitingId = targetsPane ? waiting.intentId : null
  const { loadEarlier, historyFailed = false } = older
  useEffect(() => {
    if (waitingId === null || !binding || (!loadEarlier && !historyFailed)) {
      return
    }
    if (searched.current?.intentId !== waitingId) {
      searched.current = { intentId: waitingId, pages: 0 }
    }
    // A failed page ends the search rather than leaving the tap waiting on the list's own Retry.
    if (historyFailed || !loadEarlier || searched.current.pages >= MAX_SEARCH_PAGES) {
      dispatch({ type: 'rows', binding, drawable, settled: true })
      return
    }
    searched.current.pages += 1
    loadEarlier()
  }, [waitingId, loadEarlier, historyFailed, binding, drawable, dispatch])
}

/** Drops a waiting request once the user leaves its pane or the screen; a structured chat's pane
 *  names its session, so a different session is a different pane. */
function useWaitingFence(
  state: SubagentTranscriptState,
  paneKey: string | null,
  shown: boolean,
  dispatch: (event: { type: 'close' }) => void
): void {
  const seen = useRef<{ intentId: string; paneKey: string } | null>(null)
  const wasShown = useRef(shown)
  const waiting = state.kind === 'waiting' ? state.request : null
  useEffect(() => {
    // Only a screen that was shown and then hid ends it; a tap may land before its screen shows.
    const hid = wasShown.current && !shown
    wasShown.current = shown
    if (!waiting) {
      seen.current = null
      return
    }
    const drop = () => {
      consumeIntent(waiting.intentId)
      dispatch({ type: 'close' })
    }
    if (hid) {
      drop()
      return
    }
    if (seen.current?.intentId !== waiting.intentId) {
      seen.current = null
    }
    const target = waiting.paneKey ?? seen.current?.paneKey ?? paneKey
    if (paneKey !== null && paneKey === target) {
      seen.current = { intentId: waiting.intentId, paneKey }
    } else if (seen.current !== null) {
      // Only after its pane has been shown, so the tap's own pane switch does not end it.
      drop()
    }
  }, [dispatch, paneKey, shown, waiting])
}

/** Ends a waiting request once a newer route intent that names no subagent arrives; one that
 *  names a subagent supersedes it through the reducer. */
function useSupersededFence(
  state: SubagentTranscriptState,
  intentId: string | null,
  dispatch: (event: { type: 'close' }) => void
): void {
  const waitingId = state.kind === 'waiting' ? state.request.intentId : null
  useEffect(() => {
    if (waitingId !== null && intentId !== null && intentId !== waitingId) {
      consumeIntent(waitingId)
      dispatch({ type: 'close' })
    }
  }, [dispatch, intentId, waitingId])
}

/** The rows map limited to drawable children; keeps its identity while that set and its rows hold. */
function useDrawableRows(
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>,
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
): ReadonlyMap<string, readonly NativeChatMessage[]> {
  const previous = useRef<ReadonlyMap<string, readonly NativeChatMessage[]>>(EMPTY_ROWS)
  return useMemo(() => {
    const next = new Map<string, readonly NativeChatMessage[]>()
    for (const [id, childRows] of rows) {
      if (mobileNativeChatSubagentHasDrawableRows(childRows, entries.get(id))) {
        next.set(id, childRows)
      }
    }
    const prior = previous.current
    if (
      next.size === prior.size &&
      Array.from(next).every(([id, childRows]) => prior.get(id) === childRows)
    ) {
      return prior
    }
    previous.current = next.size === 0 ? EMPTY_ROWS : next
    return previous.current
  }, [rows, entries])
}

function useMobileNativeChatSubagentEntries(
  conversation: readonly NativeChatMessage[],
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>,
  roster: StructuredAgentSubagentRoster | undefined
): ReadonlyMap<string, NativeChatSubagentEntry> {
  return useMemo(
    () =>
      mobileNativeChatSubagentEntries(
        conversation.filter((message) => mobileNativeChatMessageAgentId(message) === null),
        rows,
        roster
      ),
    [conversation, rows, roster]
  )
}
