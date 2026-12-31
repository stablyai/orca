import { roomAround } from '../../../../components/motion/room-around'
import { scrollEase, scrollEaseMs } from '../../../../components/motion/scroll-ease.web'
import {
  newestUserRow,
  rowElement,
  userRowCount,
  type CommittedChatRows
} from './mobile-native-chat-user-rows'
import {
  liftMobileNativeChatSentRow,
  type MobileNativeChatSentRowLift
} from './mobile-native-chat-sent-row-lift'

/** A sent row that has not drawn by then went elsewhere (a queue, a waiting row): follow as before. */
const EXPECT_MS = 4_000

export type MobileNativeChatPinScroller = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  getBoundingClientRect: () => { top: number; bottom: number }
}
type Box = HTMLElement
type Room = {
  key: string
  messageId?: string
  content: Box
  fallbackCount: number | null
  answered: boolean
  height: number
}
type Expected = {
  after: string | null
  count: number
  at: number
  scope: string
  settledIds?: Map<string, number>
}
type Ease =
  | { kind: 'row'; key: string; from: number; to: number; start: number; ms: number }
  | { kind: 'end'; from: number; start: number; ms: number }

export type MobileNativeChatSendPin<
  S extends MobileNativeChatPinScroller = MobileNativeChatPinScroller
> = {
  /** Before a send: the next newer user row the list draws is the one sent. */
  expect: () => void
  /** A failed or superseded send no longer owns the next row. */
  forget: (reason: 'failed' | 'keep-place') => void
  /** The send was answered: if its row leaves the chat now, as for a queue, its room goes too. */
  answered: (messageId?: string) => boolean
  /** Each layout before paint; true while an ease owns the scroll, so the place keeper stands aside. */
  layout: (s: S) => boolean
  /** Only gives the room the size it needs in this view. */
  fitRoom: (s: S) => void
  /** The reader asked for the latest. */
  easeToEnd: (s: S) => void
  /** Reader input stops any ease where it is; returns which glide was stopped, if any. */
  interrupt: () => 'row' | 'end' | null
  /** The sent row that has room below it for its reply. */
  pinnedRow: () => string | null
  /** An ease is moving the scroll, so its offsets are not the reader's distance from the end. */
  easing: () => boolean
  /** The next layout reads where rows are, for a sent row or the room below it. */
  placing: () => boolean
  /** At rest, drops the room once its empty part is off screen; true if it did. */
  dropRoom: (s: S) => boolean
  dispose: () => void
}

const topPadding = (content: Box): number =>
  Number.parseFloat(getComputedStyle(content).paddingTop) || 0
const bottomPadding = (content: Box): number =>
  Number.parseFloat(getComputedStyle(content).paddingBottom) || 0

/** What the composer covers of the view: the scroller runs on under it by its own padding. */
export const underComposer = (s: MobileNativeChatPinScroller): number =>
  s instanceof HTMLElement ? Number.parseFloat(s.style.paddingBottom) || 0 : 0

function sentRoom(
  key: string,
  content: Box,
  cur: CommittedChatRows,
  expected: Expected | null
): Room {
  const row = cur.rows[cur.keys.lastIndexOf(key)]
  // Terminal and held echoes carry pendingSend. A structured echo may still be sending.
  const answered =
    row?.pendingSend !== undefined ||
    (row !== undefined && expected?.settledIds?.has(row.id) === true)
  return { key, messageId: row?.id, content, fallbackCount: userRowCount(cur), answered, height: 0 }
}

// A second, unpinned send can replace the queued echo without changing the user row count.
// Only trust a matching row key after that, not the newest row.
function mayBeRenamed(room: Room, cur: CommittedChatRows): boolean {
  return room.fallbackCount !== null && userRowCount(cur) >= room.fallbackCount
}

/** A shortened chat clamps the scroll; go on from there so regrowth cannot throw the ease back up. */
function rebaseEndEase(
  ease: Extract<Ease, { kind: 'end' }>,
  s: MobileNativeChatPinScroller
): Extract<Ease, { kind: 'end' }> {
  const limit = Math.min(0, s.clientHeight - s.scrollHeight)
  const now = performance.now()
  const p = ease.ms <= 0 ? 1 : Math.min(1, (now - ease.start) / ease.ms)
  if (ease.from * (1 - scrollEase(p)) >= limit) {
    return ease
  }
  return { kind: 'end', from: limit, start: now, ms: scrollEaseMs(-limit, s.clientHeight) }
}

/** Pins a sent message under the top of the view and gives the reply room below it to stream into. */
export function createMobileNativeChatSendPin<S extends MobileNativeChatPinScroller>(deps: {
  rowBox: () => Box | null
  scroller: () => S | null
  latest: () => CommittedChatRows
  write: (s: S, to: number) => void
  resting: () => boolean
  /** The sent turn still runs; its room stays while it may still grow or shrink. */
  turnLive: () => boolean
  onPinned: () => void
  /** The pin's ease finished: the place keeper takes the view from here. */
  onSettled: (s: S) => void
  /** The sent row left the chat and its room went with it. */
  onGone: (fromEnd: number) => void
  /** Hold the window's first row so a long turn never cuts rows above the pinned one. */
  anchorWindow: () => void
}): MobileNativeChatSendPin<S> {
  let expected: Expected | null = null
  let ease: Ease | null = null
  let room: Room | null = null
  let scope = ''
  let frame: number | null = null
  let lift: MobileNativeChatSentRowLift | null = null
  // How far the content reached past the view at the last layout, to undo this layout's push at the end.
  let extent: number | null = null
  const reach = (s: S): number => s.scrollHeight - s.clientHeight

  const find = (box: Box, key: string): { key: string; el: Box } | null => {
    const cur = deps.latest()
    const el = rowElement(box, key) ?? rowElement(box, cur.rowKeys.current(key) ?? '')
    if (el) {
      return { key, el }
    }
    // A mid-reply send's echo goes before its row returns under a new key: until then the newest is an earlier message.
    if (room && !mayBeRenamed(room, cur)) {
      return null
    }
    const newest = newestUserRow(cur)
    const swapped = newest ? rowElement(box, newest) : null
    return newest && swapped ? { key: newest, el: swapped } : null
  }

  const clearRoom = (): void => {
    if (room) {
      room.content.style.minHeight = ''
      room = null
    }
  }

  // The room keeps the key it was pinned under; a saved message has since taken a new one.
  const pinnedRow = (): string | null => {
    if (!room) {
      return null
    }
    const { keys, rowKeys } = deps.latest()
    const next = rowKeys.current(room.key)
    // A touch hold still draws the echo even after the live transcript has replaced it.
    return next && next !== room.key && !keys.includes(room.key) ? next : room.key
  }

  const fitRoom = (s: S): void => {
    const box = deps.rowBox()
    if (!room || !box) {
      return
    }
    // A row redirect lasts one render. Remember it even while the row is off screen.
    room.key = pinnedRow() ?? room.key
    const found = find(box, room.key)
    if (!found) {
      // Cut from above the window: the room was measured with rows no longer drawn, and would show empty.
      const { keys, first } = deps.latest()
      const at = keys.indexOf(pinnedRow() ?? '')
      if (at !== -1 && at < first) {
        clearRoom()
      }
      return
    }
    room.key = found.key
    const { content } = room
    const { above } = roomAround(found.el, content)
    const height = above + s.clientHeight - underComposer(s) - topPadding(content)
    // The same place reads a hair apart while the chat moves; rounded, it would flip between two heights.
    if (Math.abs(height - room.height) >= 0.1) {
      room.height = height
      content.style.minHeight = `${height}px`
    }
  }

  const stopFrames = (): void => {
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }
  const endEase = (): void => {
    ease = null
    stopFrames()
    lift?.drop()
    lift = null
  }

  // One frame of the ease; growth or a resize mid-ease only changes where it aims.
  const step = (s: S): void => {
    if (!ease) {
      return
    }
    if (ease.kind === 'end') {
      ease = rebaseEndEase(ease, s)
    }
    const p = ease.ms <= 0 ? 1 : Math.min(1, (performance.now() - ease.start) / ease.ms)
    const at = scrollEase(p)
    if (ease.kind === 'end') {
      deps.write(s, ease.from * (1 - at))
    } else {
      const box = deps.rowBox()
      const found = box ? find(box, ease.key) : null
      if (!found && performance.now() - ease.start < EXPECT_MS) {
        return
      }
      if (found) {
        ease.key = found.key
        const y = ease.from + (ease.to - ease.from) * at
        const now = found.el.getBoundingClientRect().top - s.getBoundingClientRect().top
        deps.write(s, s.scrollTop + now - y)
        lift?.follow(found.el)
      }
    }
    if (p >= 1) {
      const kind = ease.kind
      endEase()
      if (kind === 'row') {
        deps.onSettled(s)
      }
    }
  }

  const run = (): void => {
    stopFrames()
    const tick = (): void => {
      frame = null
      const s = deps.scroller()
      if (s && ease) {
        step(s)
        if (ease) {
          frame = requestAnimationFrame(tick)
        }
      }
    }
    frame = requestAnimationFrame(tick)
  }

  const start = (s: S, box: Box, key: string, el: Box): void => {
    const content = box.parentElement
    if (!content) {
      return
    }
    const inset = topPadding(content)
    const top = el.getBoundingClientRect().top - s.getBoundingClientRect().top
    // At the end, this layout's growth already pushed the chat up: start from the last painted place, so the row glides in.
    const pushed = s.scrollTop > -1 && extent !== null ? Math.max(0, reach(s) - extent) : 0
    const from = Math.min(Math.max(top + pushed, inset), s.clientHeight)
    room = sentRoom(key, content, deps.latest(), expected)
    expected = null
    fitRoom(s)
    endEase()
    ease = {
      kind: 'row',
      key,
      from,
      to: inset,
      start: performance.now(),
      ms: scrollEaseMs(from - inset, s.clientHeight)
    }
    deps.onPinned()
    deps.anchorWindow()
    step(s)
    if (ease) {
      lift = liftMobileNativeChatSentRow(el, s, () => underComposer(s) + bottomPadding(content))
      lift?.follow(el)
      run()
    }
  }

  const reset = (): void => {
    expected = null
    endEase()
    clearRoom()
  }

  const expireExpectation = (): void => {
    if (expected && performance.now() - expected.at > EXPECT_MS) {
      expected = null
    }
  }

  /** The row this send drew, or null until it does. */
  const sentRow = (cur: CommittedChatRows): string | null => {
    const newest = expected ? newestUserRow(cur) : null
    if (!expected || !newest || newest === expected.after) {
      return null
    }
    // A row being redrawn is missing for a moment; what is left is older, not a new baseline.
    if (userRowCount(cur) < expected.count) {
      return null
    }
    const { after } = expected
    // An earlier send's echo became its transcript row: a new key, but no new message.
    const renamed = after !== null && !cur.keys.includes(after)
    if (
      newest === cur.rowKeys.current(after ?? '') ||
      (renamed && userRowCount(cur) === expected.count)
    ) {
      expected.after = newest
      return null
    }
    return newest
  }

  /** Room with no message to stand under would show as an empty screen. */
  const dropGoneRoom = (s: S): boolean => {
    const cur = deps.latest()
    const answered = room?.answered && deps.resting() ? room : null
    // Ask the list, not the page: a row far from the reader is not drawn, yet still in the chat.
    if (!answered || mayBeRenamed(answered, cur) || cur.keys.includes(pinnedRow() ?? '')) {
      return false
    }
    const gliding = ease?.kind === 'row'
    if (gliding) {
      endEase()
    }
    clearRoom()
    deps.write(s, gliding ? 0 : s.scrollTop)
    deps.onGone(Math.max(0, -s.scrollTop))
    return true
  }

  const dropRoom = (s: S): boolean => {
    if (dropGoneRoom(s)) {
      return true
    }
    const content = room?.content
    const end = content?.lastElementChild
    if (!content || !end || ease || deps.turnLive() || !deps.resting()) {
      return false
    }
    if (
      end.getBoundingClientRect().bottom <
      s.getBoundingClientRect().bottom - underComposer(s) - 0.5
    ) {
      return false
    }
    clearRoom()
    return true
  }

  return {
    expect: () => {
      const cur = deps.latest()
      const at = performance.now()
      const settledIds = expected?.scope === cur.rowKeys.scope ? expected.settledIds : undefined
      // A second send can start before the first echo draws. Carry only overlapping replies.
      settledIds?.forEach((startedAt, id) => {
        if (at - startedAt > EXPECT_MS) {
          settledIds.delete(id)
        }
      })
      expected = {
        after: newestUserRow(cur),
        count: userRowCount(cur),
        at,
        settledIds,
        scope: cur.rowKeys.scope
      }
    },
    forget: (reason) => {
      expected = null
      if (room && reason === 'keep-place') {
        room.fallbackCount = null
      }
    },
    answered: (messageId) => {
      // A card and a typed send can settle out of order before the jump draws either row.
      expireExpectation()
      if (expected && messageId) {
        expected.settledIds ??= new Map()
        expected.settledIds.set(messageId, expected.at)
      }
      if (!room || room.answered || (messageId !== undefined && messageId !== room.messageId)) {
        return false
      }
      room.answered = true
      return true
    },
    layout: (s) => {
      const cur = deps.latest()
      if (cur.rowKeys.scope !== scope) {
        scope = cur.rowKeys.scope
        const keep = expected?.scope === scope ? expected : null
        reset()
        expected = keep
      }
      expireExpectation()
      const box = deps.rowBox()
      const sent = box ? sentRow(cur) : null
      if (box && sent) {
        const el = rowElement(box, sent)
        if (el) {
          start(s, box, sent, el)
          extent = reach(s)
          return true
        }
      }
      fitRoom(s)
      const gone = dropGoneRoom(s)
      const owned = !gone && ease?.kind === 'row'
      if (!gone) {
        step(s)
      }
      if (!owned) {
        dropRoom(s)
      }
      extent = reach(s)
      return owned
    },
    fitRoom,
    // Keeps a pending expectation: a send follows the end until its echo draws, then pins it.
    easeToEnd: (s) => {
      endEase()
      const far = -s.clientHeight
      if (s.scrollTop < far) {
        deps.write(s, far)
      }
      const from = s.scrollTop
      ease = {
        kind: 'end',
        from,
        start: performance.now(),
        ms: scrollEaseMs(-from, s.clientHeight)
      }
      step(s)
      if (ease) {
        run()
      }
    },
    interrupt: () => {
      const stopped = ease?.kind ?? null
      if (ease) {
        endEase()
      }
      return stopped
    },
    pinnedRow,
    easing: () => ease !== null,
    placing: () => expected !== null || room !== null || ease !== null,
    dropRoom,
    dispose: reset
  }
}
