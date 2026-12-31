// Rows that come and go in a list someone is using: each eases open or shut where it stands, none moves
// under a finger, and a tap already on its way when cards moved lands on nothing.
import {
  Children,
  createContext,
  Fragment,
  isValidElement,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode
} from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useKeyboardCap } from '../motion/keyboard-follow'
import { FOLD_ANIMATED_ROWS, foldHoldMs, FoldRow, type FoldPhase } from './section-fold'

// As long as a second tap takes, as on sheets.
const AIM_MS = 400
// What lands this soon after a list opens is how things already were.
const OPENING_MS = 1_000
// The click a lift makes lands just after it, so what waited lets it land first.
const CLICK_MS = 50
// A lift never reaches the list when what it touched was replaced: rows wait no longer than this.
const LONGEST_TOUCH_MS = 3_000

type Touch = {
  down: () => boolean
  set: (down: boolean) => void
  /** Runs `then` once no finger is on the list; returns its cancel. */
  whenLifted: (then: () => void) => () => void
}

type TouchedList = Touch & {
  opening: () => boolean
  /** Its cards moved: taps wait until the person can have seen where to. */
  moved: () => void
  /** Told for every frame of a move, which share its wait. */
  resized: () => void
}

const TouchedListContext = createContext<TouchedList | null>(null)
export const useTouchedList = () => useContext(TouchedListContext)

function createTouch(): Touch {
  let isDown = false
  let next: ReturnType<typeof setTimeout> | undefined
  const waiting = new Set<() => void>()
  const letGo = (): void => {
    const lifted = [...waiting]
    waiting.clear()
    lifted.forEach((then) => then())
  }
  const set = (down: boolean): void => {
    clearTimeout(next)
    isDown = down
    next = setTimeout(down ? () => set(false) : letGo, down ? LONGEST_TOUCH_MS : CLICK_MS)
  }
  return {
    down: () => isDown,
    set,
    whenLifted: (then) => {
      if (!isDown) {
        then()
        return () => {}
      }
      waiting.add(then)
      return () => waiting.delete(then)
    }
  }
}

/** The list its moving rows are in. */
export function TouchedList({
  style,
  children
}: {
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const [moving, setMoving] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [list] = useState<TouchedList>(() => {
    const openedAt = Date.now()
    const touch = createTouch()
    const moved = (): void => {
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        timer.current = undefined
        // A tap that began in the wait lands on nothing too.
        touch.whenLifted(() => {
          if (timer.current === undefined) {
            setMoving(false)
          }
        })
      }, AIM_MS)
      setMoving(true)
    }
    return {
      ...touch,
      opening: () => Date.now() - openedAt < OPENING_MS,
      moved,
      resized: () => {
        if (timer.current === undefined) {
          moved()
        }
      }
    }
  })
  useEffect(() => () => clearTimeout(timer.current), [])
  const lift = (event: { nativeEvent: { touches: readonly unknown[] } }) =>
    list.set(event.nativeEvent.touches.length > 0)
  return (
    <TouchedListContext value={list}>
      <View
        style={style}
        onTouchStart={() => list.set(true)}
        onTouchEnd={lift}
        onTouchCancel={lift}
      >
        <View style={styles.list} pointerEvents={moving ? 'none' : undefined}>
          {children}
        </View>
      </View>
    </TouchedListContext>
  )
}

/** `life`: up by one each time it comes back mid-fold, so it starts over instead of as it was left. */
type Placed = { id: string; phase: FoldPhase; life: number }

/** `keys` in their new order, each row that left folding where it was. `reduced`: it goes at once, or
 *  a row that takes its place would first be drawn above its space. */
function placeRows(
  last: readonly Placed[],
  keys: readonly string[],
  still: boolean,
  reduced: boolean
): Placed[] {
  const known = new Map(last.map((row) => [row.id, row]))
  const present = new Set(keys)
  let arriving = 0
  const next = keys.map((id): Placed => {
    const row = known.get(id)
    const arrives = !still && !row && arriving++ < FOLD_ANIMATED_ROWS
    const life = row ? row.life + (row.phase === 'folding' ? 1 : 0) : 0
    return { id, phase: arrives ? 'unfolding' : 'shown', life }
  })
  if (still || reduced) {
    return next
  }
  const leaving = new Set(
    last
      .filter(({ id }) => !present.has(id))
      .slice(0, FOLD_ANIMATED_ROWS)
      .map(({ id }) => id)
  )
  let at = next.length
  for (let index = last.length - 1; index >= 0; index -= 1) {
    const { id, life } = last[index]!
    if (leaving.has(id)) {
      next.splice(at, 0, { id, phase: 'folding', life })
    } else if (present.has(id)) {
      at = next.findIndex((row) => row.id === id)
    }
  }
  return next
}

type MovingRowsOptions = {
  /** Another scope's rows (a filter's) land at once. */
  scope?: string
  /** Moves from the first second too, for rows a tap folds. */
  taps?: boolean
  /** These hold answers: the list takes no tap until they have been seen where they moved to. */
  guarded?: boolean
  /** The most one row may take, for a card over a composer. */
  room?: number
}

/** Keyed rows for a list to draw, with the ones that left still easing shut. */
export function useMovingRows(
  children: ReactNode,
  { scope = '', taps = false, guarded = false, room }: MovingRowsOptions = {}
): ReactElement[] {
  const reduced = useReduceMotion()
  const list = useTouchedList()
  const rows = new Map(
    Children.toArray(children).flatMap((row) =>
      isValidElement(row) ? [[String(row.key), row] as const] : []
    )
  )
  const keys = [...rows.keys()]
  const signature = [scope, ...keys].join('\n')
  const [placed, setPlaced] = useState(() => ({
    scope,
    signature,
    rows: placeRows([], keys, true, reduced)
  }))
  const [, setLifted] = useState(0)
  const changed = signature !== placed.signature
  const waits = changed && list !== null && list.down()
  let shown = placed
  if (changed && !waits) {
    const opening = !taps && list?.opening() === true
    const rows = placeRows(placed.rows, keys, opening || scope !== placed.scope, reduced)
    shown = { scope, signature, rows }
    setPlaced(shown)
  }
  useEffect(
    () => (waits ? list?.whenLifted(() => setLifted((count) => count + 1)) : undefined),
    [waits, list]
  )
  // A row that left is drawn as it last was.
  const drawn = useRef<ReadonlyMap<string, ReactElement>>(rows)
  const drawing = new Map(
    shown.rows.flatMap(({ id }) => {
      const row = rows.get(id) ?? drawn.current.get(id)
      return row ? [[id, row] as const] : []
    })
  )
  const placedAs = useRef(shown.signature)
  useLayoutEffect(() => {
    drawn.current = drawing
    if (guarded && placedAs.current !== shown.signature) {
      list?.moved()
    }
    placedAs.current = shown.signature
  })
  useEffect(() => {
    if (!placed.rows.some(({ phase }) => phase === 'folding')) {
      return undefined
    }
    const settle = setTimeout(
      () =>
        setPlaced((now) =>
          now === placed
            ? { ...now, rows: now.rows.filter(({ phase }) => phase !== 'folding') }
            : now
        ),
      foldHoldMs(false)
    )
    return () => clearTimeout(settle)
  }, [placed])
  return shown.rows.flatMap(({ id, phase, life }) => {
    const row = drawing.get(id)
    return row
      ? [
          // What left can wait for a finger to lift before it folds, and takes no tap meanwhile.
          <FoldRow
            key={id}
            {...{ phase, reduced, room }}
            watched={room !== undefined}
            gone={!rows.has(id)}
          >
            <Fragment key={life}>{row}</Fragment>
          </FoldRow>
        ]
      : []
  })
}

export function MovingRows({ children, ...options }: MovingRowsOptions & { children: ReactNode }) {
  return useMovingRows(children, options)
}

/** Folds away with its content kept mounted, for a card whose picks or a box whose draft must stay. */
export function KeptFold({
  open,
  children,
  ...sizes
}: {
  open: boolean
  children: ReactNode
} & Pick<Parameters<typeof FoldRow>[0], 'room' | 'onOpens'>) {
  const reduced = useReduceMotion()
  const [gone, setGone] = useState(!open)
  useEffect(() => {
    if (open) {
      setGone(false)
      return undefined
    }
    const settle = setTimeout(() => setGone(true), foldHoldMs(false))
    return () => clearTimeout(settle)
  }, [open])
  // What it held may go before it has folded.
  const last = useRef(children)
  useLayoutEffect(() => {
    if (open) {
      last.current = children
    }
  })
  const folded = !open && (gone || reduced)
  return (
    <FoldRow phase={open ? 'shown' : 'folding'} reduced={reduced} watched {...sizes}>
      <View style={folded ? styles.gone : styles.kept}>
        {folded ? children : (children ?? last.current)}
      </View>
    </FoldRow>
  )
}

/** The most a card docked in a column over the keyboard may take: 60% of what `pad` leaves of the column
 *  it draws `probe` in, or all of it to type an answer or on a phone held sideways. `cap` goes on the
 *  dock and moves with the keys; `room` is the card's own part, less what the dock keeps `below` it. */
export function useDockRoom({
  typing,
  pad,
  below = 0
}: {
  typing: boolean
  pad: number
  below?: number
}): { room: number; cap: ViewStyle | null; probe: ReactElement } {
  const [column, setColumn] = useState(0)
  const { isLandscapePhone } = useResponsiveLayout()
  // From where the keys will be, not where they are: the card then rides them at its final height.
  const most = Math.max(0, column - pad) * (typing || isLandscapePhone ? 1 : 0.6)
  const cap = useKeyboardCap(most, pad)
  return {
    room: column && most - below,
    cap: column ? cap : null,
    probe: (
      <View
        style={styles.probe}
        pointerEvents="none"
        onLayout={({ nativeEvent }) => setColumn(nativeEvent.layout.height)}
      />
    )
  }
}

const styles = StyleSheet.create({
  probe: { position: 'absolute', top: 0, bottom: 0, width: 0 },
  list: { flexGrow: 1 },
  gone: { display: 'none' },
  kept: { flexShrink: 1, minHeight: 0 }
})
