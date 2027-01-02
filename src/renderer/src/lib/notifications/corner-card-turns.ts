import { useEffect } from 'react'
import { create } from 'zustand'
import { subscribeAutoAckPresenceSignals } from '@/attention/agent-auto-ack-presence'
import { isOrcaWindowForegroundFocused } from '@/attention/orca-window-foreground-focus'
import { DESKTOP_AWAY_SECONDS } from '#shared/app-lifecycle/presence/desktop-away-threshold'
import type { FeatureTipId } from '#shared/feature-education/feature-tips'
import { isRecord } from '#shared/validation/record'

/** First in line first. How to choose: docs/styleguide/components.md#corner-cards. */
const KINDS = ['notice', 'update', 'promo'] as const
type Kind = (typeof KINDS)[number]

/** Every optional card for the bottom-right corner; one shows at a time. Within a kind, listed order is line order. */
const CORNER_CARDS = {
  'agent-auto-update': 'notice',
  'codex-shared-settings': 'notice',
  'shared-bots': 'notice',
  'agent-cli-update': 'update',
  // New features go at the top, so older tips never hold one back.
  announcement: 'promo',
  'threads-status-tip': 'promo',
  'unified-sidebar-intro': 'promo',
  'chat-ui-here': 'promo',
  'bots-teammate': 'promo',
  'bot-work-intro': 'promo',
  'app-rail-intro': 'promo',
  'language-pack': 'promo',
  'claude-theme-sync': 'promo',
  'agent-session-search': 'promo',
  'orca-cli': 'promo',
  'cmd-j-palette': 'promo',
  'voice-dictation': 'promo',
  'star-nag': 'promo'
} as const satisfies Record<string, Kind> & Record<FeatureTipId, Kind>

export type CornerCardId = keyof typeof CORNER_CARDS
/** Orca's own update skips the line, and takes the corner from anything but a notice. */
const ORCA_UPDATE = 'orca-update'

const isCornerCardId = (id: string): id is CornerCardId => Object.hasOwn(CORNER_CARDS, id)
const LINE = KINDS.flatMap((kind) =>
  Object.keys(CORNER_CARDS)
    .filter(isCornerCardId)
    .filter((id) => CORNER_CARDS[id] === kind)
)
const STORAGE_KEY = 'orca.cornerCards.v1'
const DAY_MS = 24 * 60 * 60_000
/** Closing one card must not bring up the next at once. */
const QUIET_AFTER_CARD_MS = 10 * 60_000
/** A promotion appears only after this long without input, so it never lands on someone at work. */
const BREAK_MS = DESKTOP_AWAY_SECONDS * 1000
/** Enough once a promotion has gone a day without such a break, so nobody misses them for good. */
const LATE_BREAK_MS = 30_000
/** Timers stop while the computer sleeps, so long waits are checked against the clock. */
const RECHECK_MS = 60_000
const IN_USE_RECHECK_MS = 1000
/** A card up for a day counts as ignored only once someone has also used Orca this long beside it. */
const NOTICED_AFTER_MS = 15 * 60_000

/** One unanswered showing; it goes on when the card steps aside for a while or Orca restarts. */
type Showing = { shownAt: number; usedMs: number; leftAt?: number }
type Saved = {
  showings: Record<string, Showing>
  /** The last promotion, which the next one waits a day from. */
  promo?: { id: string; leftAt?: number }
  /** Since when each promotion has only needed a break. */
  ready: Record<string, number>
  /** Since when an open Orca update card has kept something waiting. */
  heldSince?: number
  /** Cards left open for a day; they go behind the others. */
  ignored: Record<string, number>
  /** Cards this profile has been shown, for counting each once. */
  introduced: string[]
}

export const useCornerCards = create<{
  current: CornerCardId | null
  waiting: ReadonlySet<CornerCardId>
  orcaUpdateShowing: boolean
}>(() => ({ current: null, waiting: new Set(), orcaUpdateShowing: false }))

let lastCard: { id: CornerCardId | typeof ORCA_UPDATE; endedAt: number } | null = null
let timer: number | undefined
let saved: Saved | null = null
let lastInputAt: number | null = null
/** When the card on screen was last credited with being looked past. */
let lastTickAt = 0
/** From the system's own idle time, for input this window can't see. */
let desktopAway = false
/** Shown while Orca's update card was already up, so that card doesn't send it away. */
let besideUpdate: CornerCardId | null = null

function parseTimes(value: unknown): Record<string, number> {
  return Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number'
    )
  )
}

function parseShowings(value: unknown): Record<string, Showing> {
  return Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).flatMap(([id, showing]) => {
      if (!isRecord(showing) || typeof showing.shownAt !== 'number') {
        return []
      }
      const { shownAt, usedMs, leftAt } = showing
      const parsed: Showing = { shownAt, usedMs: typeof usedMs === 'number' ? usedMs : 0 }
      return [[id, typeof leftAt === 'number' ? { ...parsed, leftAt } : parsed]]
    })
  )
}

const NOTHING_SAVED: Saved = { showings: {}, ready: {}, ignored: {}, introduced: [] }

function readSaved(): Saved {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (isRecord(parsed)) {
      const { promo, heldSince, introduced } = parsed
      return {
        showings: parseShowings(parsed.showings),
        ...(isRecord(promo) && typeof promo.id === 'string'
          ? {
              promo: {
                id: promo.id,
                ...(typeof promo.leftAt === 'number' ? { leftAt: promo.leftAt } : {})
              }
            }
          : {}),
        ready: parseTimes(parsed.ready),
        ...(typeof heldSince === 'number' ? { heldSince } : {}),
        ignored: parseTimes(parsed.ignored),
        introduced: Array.isArray(introduced)
          ? introduced.filter((id): id is string => typeof id === 'string')
          : []
      }
    }
  } catch {
    // Starts over, as on a first launch.
  }
  return NOTHING_SAVED
}

function memory(): Saved {
  saved ??= readSaved()
  return saved
}

function remember(change: Partial<Saved>): void {
  saved = { ...memory(), ...change }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(saved))
  } catch {
    // `saved` still holds it until Orca quits.
  }
}

/** A start in the future means the clock was set back; waiting for it could take far too long. */
function remaining(start: number, interval: number): number {
  const elapsed = Date.now() - start
  return elapsed < 0 ? 0 : Math.max(0, interval - elapsed)
}

/** Opening Orca counts as input, so nothing promotional greets a launch. */
function watchInput(): void {
  if (lastInputAt !== null) {
    return
  }
  lastInputAt = Date.now()
  subscribeAutoAckPresenceSignals(
    () => settle(),
    () => {
      lastInputAt = Date.now()
    }
  )
}

/** Input inside an embedded page never reaches this window. */
function usingEmbeddedPage(): boolean {
  const tag = document.activeElement?.tagName
  return (tag === 'WEBVIEW' || tag === 'IFRAME') && isOrcaWindowForegroundFocused()
}

/** Asked while a page has focus, for the next check. */
function readDesktopAway(): void {
  if (!usingEmbeddedPage()) {
    desktopAway = false
    return
  }
  void window.api?.notifications
    ?.getDesktopAwayState?.()
    .then((away) => {
      desktopAway = away === true
    })
    .catch(() => {
      desktopAway = false
    })
}

function breakWait(length: number): number {
  if (usingEmbeddedPage()) {
    if (desktopAway) {
      return 0
    }
    lastInputAt = Date.now()
  }
  return remaining(lastInputAt ?? Date.now(), length)
}

const isNotice = (id: CornerCardId): boolean => CORNER_CARDS[id] === 'notice'
const isPromo = (id: CornerCardId): boolean => CORNER_CARDS[id] === 'promo'

/** The showing a card would go on with; a day after it left, it is a new one. */
function showingOf(id: string): Showing | undefined {
  const showing = memory().showings[id]
  return showing && (showing.leftAt === undefined || remaining(showing.leftAt, DAY_MS) > 0)
    ? showing
    : undefined
}

/** The next promotion waits a day from when the last one was closed, or shown if nobody closes it. */
function promoWait(id: CornerCardId, waiting: ReadonlySet<CornerCardId>): number {
  const last = memory().promo
  if (!last || last.id === id) {
    return 0
  }
  const shownAt = showingOf(last.id)?.shownAt
  const unanswered = isCornerCardId(last.id) && waiting.has(last.id)
  return remaining((unanswered ? shownAt : undefined) ?? last.leftAt ?? shownAt ?? 0, DAY_MS)
}

/** Everything a card waits for except the person. */
function turnWait(id: CornerCardId, waiting: ReadonlySet<CornerCardId>): number {
  const quiet =
    !lastCard || lastCard.id === id ? 0 : remaining(lastCard.endedAt, QUIET_AFTER_CARD_MS)
  return Math.max(quiet, isPromo(id) ? promoWait(id, waiting) : 0)
}

function promoBreakWait(id: CornerCardId, waiting: ReadonlySet<CornerCardId>): number {
  const { ready, ignored } = memory()
  // A card that just stepped aside for a dialog comes straight back.
  const steppedAside =
    lastCard?.id === id &&
    ignored[id] === undefined &&
    remaining(lastCard.endedAt, QUIET_AFTER_CARD_MS) > 0
  if (!isPromo(id) || steppedAside) {
    return 0
  }
  // The wait belongs to the line: a newer card uses the one an older card built up.
  const late = LINE.some(
    (other) =>
      waiting.has(other) && ready[other] !== undefined && remaining(ready[other], DAY_MS) === 0
  )
  return breakWait(late ? LATE_BREAK_MS : BREAK_MS)
}

function cardWait(id: CornerCardId, waiting: ReadonlySet<CornerCardId>): number {
  return Math.max(turnWait(id, waiting), promoBreakWait(id, waiting))
}

/** Starts the days after which a wait is cut short. */
function noteDelays(ids: Iterable<CornerCardId>, waiting: ReadonlySet<CornerCardId>): void {
  const { ready, heldSince } = memory()
  const now = Date.now()
  const due = [...ids].filter((id) => !isNotice(id) && turnWait(id, waiting) === 0)
  const added = due.filter((id) => isPromo(id) && ready[id] === undefined)
  if (added.length > 0) {
    remember({ ready: { ...ready, ...Object.fromEntries(added.map((id) => [id, now])) } })
  }
  if (due.length > 0 && heldSince === undefined && useCornerCards.getState().orcaUpdateShowing) {
    remember({ heldSince: now })
  }
}

/** An update left open for days must not keep every announcement from someone. */
function clearOfOrcaUpdate(id: CornerCardId): boolean {
  const { heldSince } = memory()
  return (
    !useCornerCards.getState().orcaUpdateShowing ||
    isNotice(id) ||
    besideUpdate === id ||
    (heldSince !== undefined && remaining(heldSince, DAY_MS) === 0)
  )
}

function wasIgnored(id: CornerCardId): boolean {
  const showing = showingOf(id)
  return (
    showing !== undefined &&
    remaining(showing.shownAt, DAY_MS) === 0 &&
    showing.usedMs >= NOTICED_AFTER_MS
  )
}

/** Swapping cards under the pointer or the focus would send a click to the wrong one. */
function stackInUse(): boolean {
  const stack = document.querySelector('.notification-card-stack')
  return stack !== null && stack.matches(':hover, :focus-within') && breakWait(BREAK_MS) > 0
}

/** Credits the card on screen with the time someone used Orca beside it. */
function noteUse(id: CornerCardId): void {
  const now = Date.now()
  const showing = memory().showings[id]
  const elapsed = now - lastTickAt
  if (
    showing &&
    showing.usedMs < NOTICED_AFTER_MS &&
    elapsed > 0 &&
    lastInputAt !== null &&
    lastInputAt > lastTickAt
  ) {
    remember({
      showings: {
        ...memory().showings,
        [id]: { ...showing, usedMs: showing.usedMs + Math.min(elapsed, RECHECK_MS) }
      }
    })
  }
  lastTickAt = now
}

function noteLeft(id: CornerCardId, waiting: ReadonlySet<CornerCardId>): void {
  const leftAt = Date.now()
  const { promo, showings } = memory()
  const showing = showings[id]
  lastCard = { id, endedAt: leftAt }
  remember({
    // Stepping aside doesn't end a showing, however long something else has the corner.
    ...(showing && !waiting.has(id)
      ? { showings: { ...showings, [id]: { ...showing, leftAt } } }
      : {}),
    ...(promo?.id === id ? { promo: { id, leftAt } } : {})
  })
}

/** Puts an ignored card behind the others; it starts over when its turn comes round again. */
function sendBehind(id: CornerCardId): void {
  const { promo, ignored } = memory()
  const { [id]: showing, ...showings } = memory().showings
  remember({
    showings,
    ignored: { ...ignored, [id]: Date.now() },
    // The others have already waited a day from when it showed.
    ...(promo?.id === id ? { promo: { id, leftAt: showing?.shownAt ?? 0 } } : {})
  })
}

function noteShown(id: CornerCardId): void {
  const now = Date.now()
  const { [id]: _, ...showings } = memory().showings
  const going = showingOf(id)
  const { shownAt, usedMs } = going ?? { shownAt: now, usedMs: 0 }
  lastTickAt = now
  remember({
    showings: { ...showings, [id]: { shownAt, usedMs } },
    // The same card coming back must not restart the others' waits.
    ...(isPromo(id) ? { promo: { id }, ...(going ? {} : { ready: {} }) } : {})
  })
}

/** Whose turn is next, whether or not it can start yet. Ignored cards wait until no other card is due. */
function nextInLine(
  candidates: readonly CornerCardId[],
  waiting: ReadonlySet<CornerCardId>
): CornerCardId | undefined {
  const { ignored } = memory()
  const { current } = useCornerCards.getState()
  // Waiting counts even if an update card holds it back, or an ignored card would take its place.
  const freshDue = [...waiting].some((id) => id !== current && ignored[id] === undefined)
  return candidates.find(
    (id) => (!freshDue || ignored[id] === undefined) && turnWait(id, waiting) === 0
  )
}

function settle(waiting: ReadonlySet<CornerCardId> = useCornerCards.getState().waiting): void {
  window.clearTimeout(timer)
  readDesktopAway()
  const { current: previous, orcaUpdateShowing } = useCornerCards.getState()
  const visible = document.visibilityState === 'visible'
  let held = previous
  if (held !== null && !waiting.has(held)) {
    // First, so the next card waits from this close.
    noteLeft(held, waiting)
    if (isPromo(held) && !orcaUpdateShowing) {
      // Someone had their say between updates; being pushed aside by each one doesn't count.
      remember({ heldSince: undefined })
    }
    held = null
  } else if (held !== null && visible) {
    noteUse(held)
  }
  const { ignored } = memory()
  const line = LINE.filter((id) => waiting.has(id) && clearOfOrcaUpdate(id)).sort(
    (a, b) => (ignored[a] ?? 0) - (ignored[b] ?? 0)
  )
  const others = line.filter((id) => id !== held)
  let current = held
  let ignoring = false
  let recheck = RECHECK_MS

  // Hidden, nobody would see a card start; coming back settles the line again.
  if (held === null && visible) {
    let next = nextInLine(line, waiting)
    // Up for a day before Orca restarted: someone else's turn.
    if (next !== undefined && wasIgnored(next) && others.length > 1) {
      sendBehind(next)
      const moved = next
      next = nextInLine(
        line.filter((id) => id !== moved),
        waiting
      )
    }
    noteDelays(waiting, waiting)
    const wait = next === undefined ? RECHECK_MS : cardWait(next, waiting)
    current = next !== undefined && wait === 0 ? next : null
    recheck = Math.min(recheck, wait)
  } else if (held !== null) {
    const notice = others.find((id) => isNotice(id) && ignored[id] === undefined)
    if (visible && !isNotice(held) && notice !== undefined) {
      current = notice
    } else if (!clearOfOrcaUpdate(held)) {
      current = null
    } else if (visible && (ignored[held] !== undefined || wasIgnored(held))) {
      const next = nextInLine(others, waiting)
      noteDelays(others, waiting)
      // A card already sent behind the others makes way for a new one only, until it is ignored again.
      if (next !== undefined && (wasIgnored(held) || ignored[next] === undefined)) {
        const wait = Math.max(
          cardWait(next, waiting),
          ignored[next] === undefined ? 0 : breakWait(BREAK_MS)
        )
        current = wait === 0 ? next : held
        ignoring = true
        recheck = Math.min(recheck, wait)
      }
    }
    if (current !== held && stackInUse()) {
      current = held
      recheck = IN_USE_RECHECK_MS
    }
  }
  if (orcaUpdateShowing) {
    noteDelays(waiting, waiting)
  }

  if (held !== current) {
    if (held !== null) {
      noteLeft(held, waiting)
      if (ignoring) {
        sendBehind(held)
      }
    }
    if (current !== null) {
      besideUpdate = orcaUpdateShowing ? current : null
      noteShown(current)
    }
  }
  if (visible) {
    scheduleRecheck(current, waiting, recheck)
  }
  useCornerCards.setState({ current, waiting })
}

function scheduleRecheck(
  current: CornerCardId | null,
  waiting: ReadonlySet<CornerCardId>,
  recheck: number
): void {
  const unsettled = [...waiting].some((id) => id !== current)
  // A prepared star request polls from outside the queue, so even a lone card needs usage credit.
  const measuring = current !== null && (memory().showings[current]?.usedMs ?? 0) < NOTICED_AFTER_MS
  if (unsettled || measuring || recheck === IN_USE_RECHECK_MS) {
    timer = window.setTimeout(() => settle(), Math.max(IN_USE_RECHECK_MS, recheck))
  }
}

function join(id: CornerCardId): void {
  watchInput()
  const { waiting } = useCornerCards.getState()
  const { ignored, showings } = memory()
  if (ignored[id] !== undefined && showings[id] !== undefined && !showingOf(id)) {
    // Answered since it was ignored, so this is a new ask.
    const { [id]: _, ...others } = ignored
    remember({ ignored: others })
  }
  if (!waiting.has(id)) {
    settle(new Set(waiting).add(id))
  }
}

function leave(id: CornerCardId): void {
  const waiting = new Set(useCornerCards.getState().waiting)
  if (waiting.delete(id)) {
    settle(waiting)
  }
}

function setOrcaUpdateShowing(orcaUpdateShowing: boolean): void {
  if (!orcaUpdateShowing) {
    besideUpdate = null
    remember({ heldSince: undefined })
    lastCard = { id: ORCA_UPDATE, endedAt: Date.now() }
  }
  useCornerCards.setState({ orcaUpdateShowing })
  settle()
}

/** Gives Orca's update card the corner: other offers step aside while it shows, and come back later. */
export function useOrcaUpdateHold(showing: boolean): void {
  useEffect(() => {
    if (!showing) {
      return
    }
    setOrcaUpdateShowing(true)
    return () => setOrcaUpdateShowing(false)
  }, [showing])
}

/** Whether this card may show now. While `due` it waits in line; it can step aside and come back, so end `due` only when answered or blocked. */
export function useCornerCardTurn(id: CornerCardId, due: boolean): boolean {
  const current = useCornerCards((state) => state.current === id)
  useEffect(() => {
    if (!due) {
      return
    }
    join(id)
    return () => leave(id)
  }, [id, due])
  return due && current
}

/** Whether this card would show at once, for an ask that is spent when sent. */
export function cornerCardTurnFree(id: CornerCardId): boolean {
  watchInput()
  readDesktopAway()
  const { current, waiting } = useCornerCards.getState()
  const asking = new Set(waiting).add(id)
  // It waits like the others without joining them.
  noteDelays([id], asking)
  const ahead = [...waiting].filter((other) => other !== id && !(other === current && givesWay()))
  return (
    document.visibilityState === 'visible' &&
    clearOfOrcaUpdate(id) &&
    !ahead.some((other) => memory().ignored[other] === undefined) &&
    (current === null || (givesWay() && !stackInUse())) &&
    cardWait(id, asking) === 0
  )
}

/** Whether the card on screen has been ignored long enough to make way for a new one. */
function givesWay(): boolean {
  const { current } = useCornerCards.getState()
  return current !== null && (memory().ignored[current] !== undefined || wasIgnored(current))
}

/** True the first time a profile is shown this card; a card can return many times before it is answered. */
export function isFirstShowing(id: CornerCardId): boolean {
  const { introduced } = memory()
  if (introduced.includes(id)) {
    return false
  }
  remember({ introduced: [...introduced, id] })
  return true
}
