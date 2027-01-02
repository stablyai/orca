import {
  Component,
  createContext,
  useCallback,
  useContext,
  type ComponentProps,
  type ReactNode
} from 'react'
import { View, type FlatListProps } from 'react-native'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import {
  CONTENT_RESIZE_MS,
  cubicBezierCss,
  EASE_OUT_CSS,
  SHEET_CURVE
} from '../../components/motion/sheet-motion-values'
import { noteRowsMoving } from '../../platform/repeat-tap'
import type { FileExplorerRow } from './file-tree'
import { fileTreePlace, keepFileTreePlace } from './file-tree-place'

// Opening a folder slides the rows below it down off its files; closing slides them back over.
// The list lays its rows out at their final place at once and only the rows on screen move, by
// transform, so a folder of hundreds costs no more than a small one.

const FOLD_EASING = cubicBezierCss(SHEET_CURVE)
const FOLD_CLOSE_MS = 200
const FADE = { duration: MOTION_ROLES.contentSwap.crossfadeMs, easing: EASE_OUT_CSS } as const

type RowElements = Map<string, HTMLElement>
/** `top` is where it is drawn, `rest` where it is going. */
type SeenRow = { node: HTMLElement; top: number; rest: number; height: number; opacity: number }
/** The rows as last painted: every one's place in the tree, and where the drawn ones were. */
type Before = { order: ReadonlyMap<string, number>; rows: ReadonlyMap<string, SeenRow> }
type MovingRow = { node: HTMLElement; from: number; top: number; height: number }

const RowElementsContext = createContext<RowElements | null>(null)

/** The list's cell; it tells the motion which element draws which row. */
export function FileTreeCell({
  item,
  children,
  style,
  onLayout,
  onFocusCapture
}: ComponentProps<NonNullable<FlatListProps<FileExplorerRow>['CellRendererComponent']>>) {
  const elements = useContext(RowElementsContext)
  const { id } = item
  const ref = useCallback(
    (node: unknown) => {
      if (node instanceof HTMLElement) {
        elements?.set(id, node)
      } else {
        elements?.delete(id)
      }
    },
    [elements, id]
  )
  return (
    <View ref={ref} style={style} onLayout={onLayout} onFocusCapture={onFocusCapture}>
      {children}
    </View>
  )
}

type Props = {
  /** Whose files these are; the list starts where it was last left. */
  scope: string
  rows: readonly FileExplorerRow[]
  /** False while the rows are search results, which swap at once and keep no place. */
  tree: boolean
  reduceMotion: boolean
  /** The colour under the rows: a sliding row covers what it passes over. */
  surface: string
  children: ReactNode
}

function sameRows(a: readonly FileExplorerRow[], b: readonly FileExplorerRow[]): boolean {
  return a === b || (a.length === b.length && a.every((row, index) => row.id === b[index].id))
}

function orderOf(rows: readonly FileExplorerRow[]): Map<string, number> {
  return new Map(rows.map((row, index) => [row.id, index]))
}

export class FileTreeMotion extends Component<Props> {
  private readonly elements: RowElements = new Map()
  private readonly running = new Map<HTMLElement, Animation>()
  /** Rows the list no longer draws, kept until what slides over them has covered them. */
  private readonly ghosts = new Map<string, HTMLElement>()
  private frame: HTMLElement | null = null
  private before: Before | null = null
  /** Watches the list grow towards `pendingScroll`. */
  private growth: ResizeObserver | null = null
  /** The scroll to come back to, until the list is long enough for it or a finger takes over. */
  private pendingScroll = fileTreePlace(this.props.scope).scrollTop

  componentDidMount() {
    this.restoreScroll()
    const content = this.content()
    if (this.pendingScroll !== 0 && content) {
      // The list knows how tall the rows it has not drawn are once it has measured the first ones.
      this.growth = new ResizeObserver(this.restoreScroll)
      this.growth.observe(content)
    }
  }

  getSnapshotBeforeUpdate(previous: Props): null {
    if (previous.tree && this.props.tree && !sameRows(previous.rows, this.props.rows)) {
      // Two commits before one paint: the first one's rows are what is on screen.
      this.before ??= this.capture(previous.rows)
    }
    return null
  }

  componentDidUpdate(previous: Props) {
    if (previous.rows !== this.props.rows && this.props.tree) {
      this.restoreScroll()
    }
    if (this.before) {
      // After the list's own second commit, which adds the rows that now fit, and before the paint.
      queueMicrotask(this.play)
    }
  }

  componentWillUnmount() {
    this.before = null
    this.endRestore()
    this.stop()
  }

  render() {
    return (
      <RowElementsContext value={this.elements}>
        <View ref={this.setFrame} style={FRAME_STYLE}>
          {this.props.children}
        </View>
      </RowElementsContext>
    )
  }

  private readonly setFrame = (node: unknown) => {
    this.frame?.removeEventListener('scroll', this.onScroll, { capture: true })
    this.frame?.removeEventListener('pointerdown', this.endRestore, { capture: true })
    this.frame = node instanceof HTMLElement ? node : null
    this.frame?.addEventListener('scroll', this.onScroll, { capture: true, passive: true })
    this.frame?.addEventListener('pointerdown', this.endRestore, {
      capture: true,
      passive: true
    })
  }

  private readonly onScroll = (event: Event) => {
    if (this.props.tree && this.pendingScroll === 0 && event.target instanceof HTMLElement) {
      keepFileTreePlace(this.props.scope, { scrollTop: event.target.scrollTop })
    }
  }

  private readonly endRestore = () => {
    this.pendingScroll = 0
    this.growth?.disconnect()
    this.growth = null
  }

  private readonly restoreScroll = () => {
    const scroller = this.content()?.parentElement
    if (this.pendingScroll === 0 || !scroller) {
      return
    }
    scroller.scrollTop = this.pendingScroll
    if (scroller.scrollTop >= this.pendingScroll - 1) {
      this.endRestore()
    }
  }

  /** The element the rows are stacked in. */
  private content(): HTMLElement | null {
    const [first] = this.elements.values()
    return first?.parentElement ?? null
  }

  private capture(rows: readonly FileExplorerRow[]): Before | null {
    const content = this.content()
    if (this.pendingScroll !== 0 || !content) {
      return null
    }
    const contentTop = content.getBoundingClientRect().top
    const seen = [...this.ghosts, ...this.elements].map(([id, node]): [string, SeenRow] => {
      const { top, height } = node.getBoundingClientRect()
      const opacity = this.running.has(node) ? Number(getComputedStyle(node).opacity) : 1
      return [id, { node, top, rest: contentTop + node.offsetTop, height, opacity }]
    })
    return { order: orderOf(rows), rows: new Map(seen) }
  }

  private readonly play = () => {
    const { before } = this
    // Another render before the paint asks again for a motion that already plays.
    if (!before) {
      return
    }
    this.before = null
    this.stop()
    const content = this.content()
    const view = this.frame?.getBoundingClientRect()
    if (!content || !view) {
      return
    }
    const crosses = (top: number, bottom: number) => top < view.bottom && bottom > view.top
    const order = orderOf(this.props.rows)
    const contentTop = content.getBoundingClientRect().top
    const arriving: { node: HTMLElement; opacity: number }[] = []
    const moving: MovingRow[] = []
    let leaving = false

    for (const [id, node] of this.elements) {
      const { top, height } = node.getBoundingClientRect()
      const was = before.order.get(id)
      const seen = before.rows.get(id)
      if (was === undefined) {
        if (crosses(top, top + height)) {
          arriving.push({ node, opacity: seen?.opacity ?? 0 })
        }
        continue
      }
      // A row the list had not drawn was as far off as the rows that came or went above it.
      const from = seen?.top ?? top + (was - (order.get(id) ?? was)) * height
      moving.push({ node, from, top, height })
    }
    if (!this.props.reduceMotion) {
      for (const [id, { node, top: from, rest, height, opacity }] of before.rows) {
        if (this.elements.has(id) || !crosses(from, from + height)) {
          continue
        }
        const was = before.order.get(id)
        const index = order.get(id)
        if (index === undefined || was === undefined) {
          leaving = true
          this.addGhost(content, id, node, from - contentTop, false)
          this.run(node, [{ opacity }, { opacity: 0 }], FADE)
          continue
        }
        // Pushed past what the list draws, it still covers the files on its way out.
        const top = rest + (index - was) * height
        if (Math.abs(from - top) >= 1) {
          this.addGhost(content, id, node, top - contentTop, true)
          moving.push({ node, from, top, height })
        }
      }
      const duration = leaving && arriving.length === 0 ? FOLD_CLOSE_MS : CONTENT_RESIZE_MS
      this.slide(
        moving.filter(
          ({ from, top, height }) =>
            Math.abs(from - top) >= 1 && crosses(Math.min(from, top), Math.max(from, top) + height)
        ),
        view.bottom,
        duration
      )
    }
    for (const { node, opacity } of arriving) {
      this.run(node, [{ opacity }, { opacity: 1 }], FADE)
    }
  }

  private slide(rows: readonly MovingRow[], bottom: number, duration: number) {
    noteRowsMoving(duration)
    // Rows off to somewhere far below only need to clear the screen, at a speed the eye can follow.
    const reach = bottom - Math.min(...rows.map(({ from, top }) => Math.min(from, top)))
    for (const { node, from, top } of rows) {
      const travel = Math.max(-reach, Math.min(reach, from - top))
      const start = top < bottom ? travel : from - top
      node.style.backgroundColor = this.props.surface
      this.run(
        node,
        [{ transform: `translateY(${start}px)` }, { transform: `translateY(${start - travel}px)` }],
        { duration, easing: FOLD_EASING }
      )
    }
  }

  private addGhost(
    content: HTMLElement,
    id: string,
    node: HTMLElement,
    top: number,
    above: boolean
  ) {
    Object.assign(node.style, {
      position: 'absolute',
      top: `${top}px`,
      left: '0',
      right: '0',
      zIndex: above ? '1' : '-1',
      pointerEvents: 'none'
    })
    node.setAttribute('aria-hidden', 'true')
    content.append(node)
    this.ghosts.set(id, node)
  }

  private run(node: HTMLElement, frames: Keyframe[], timing: KeyframeAnimationOptions) {
    const animation = node.animate(frames, { ...timing, fill: 'both' })
    this.running.set(node, animation)
    animation.onfinish = () => this.release(node)
  }

  private release(node: HTMLElement) {
    const animation = this.running.get(node)
    this.running.delete(node)
    if (animation) {
      animation.onfinish = null
      animation.cancel()
    }
    node.style.backgroundColor = ''
    for (const [id, ghost] of this.ghosts) {
      if (ghost === node) {
        this.ghosts.delete(id)
        ghost.remove()
      }
    }
  }

  private stop() {
    for (const node of this.running.keys()) {
      this.release(node)
    }
  }
}

const FRAME_STYLE = { flex: 1 } as const
