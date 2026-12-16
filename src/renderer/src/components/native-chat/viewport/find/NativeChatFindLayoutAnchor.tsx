import { Component, type ReactNode } from 'react'
import {
  captureNativeChatLayoutAnchor,
  watchNativeChatReflow,
  type NativeChatLayoutAnchor as Anchor
} from './native-chat-layout-anchor'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'
import { nativeChatScrollOffsetWithin } from '../virtualization/use-native-chat-viewport-align'

type Props = {
  layout?: Pick<
    NativeChatTranscriptWindow,
    'viewport' | 'scrollMargin' | 'alignToViewportTop' | 'readerInputVersion' | 'virtualItems'
  >
  transcriptKey?: string
  navigating?: boolean
  unfolded: boolean
  transcript: React.RefObject<HTMLDivElement | null>
  isFollowingEnd: () => boolean
  restore: NativeChatTranscriptWindow['restoreFindAnchor']
  children: ReactNode
}

const focusTargets = new WeakMap<HTMLElement, { top: number; version: number }>()

type Viewport = NativeChatTranscriptWindow['viewport']

function textSizeChanged(before: Viewport['typography'] | undefined, next: Props): boolean {
  const after = next.layout?.viewport.typography
  return (
    before?.spacingScale !== after?.spacingScale || before?.lineHeightPx !== after?.lineHeightPx
  )
}

/** Keep the reader's position across Find, resize and text zoom. */
export class NativeChatFindLayoutAnchor extends Component<
  Props,
  Record<string, never>,
  Anchor | null
> {
  private parked?: { transcriptKey?: string; viewport: Viewport; anchor: Anchor; version: number }
  private pendingInset: { anchor: Anchor; version: number } | null = null
  private resizing?: { anchor: Anchor; version: number }
  private reflow?: ReturnType<typeof watchNativeChatReflow>

  // React Activity disconnects layout effects before hiding a tab and reconnects them on reveal.
  componentWillUnmount(): void {
    this.cancelReflow()
    const { layout, transcript, isFollowingEnd } = this.props
    if (layout?.viewport.isVisible) {
      this.park(
        this.props,
        isFollowingEnd() ? null : captureNativeChatLayoutAnchor(transcript.current, 'hide')
      )
    }
  }

  componentDidMount(): void {
    if (this.parked && this.props.layout?.viewport.isVisible) {
      this.resume()
    }
  }

  private park({ transcriptKey, layout }: Props, anchor: Anchor | null): void {
    this.parked =
      layout && anchor
        ? { transcriptKey, viewport: layout.viewport, anchor, version: layout.readerInputVersion() }
        : undefined
  }

  private resume(): void {
    const { layout } = this.props
    // Activity can reveal the old width before the virtualizer reconnects to the pane.
    const scroll = this.props.transcript.current?.closest<HTMLElement>('[data-native-chat-scroll]')
    if (!layout?.viewport.width || layout.viewport.width !== scroll?.clientWidth) {
      return
    }
    const saved = this.parked
    this.parked = undefined
    if (
      !saved ||
      saved.version !== layout.readerInputVersion() ||
      this.props.navigating ||
      saved.transcriptKey !== this.props.transcriptKey ||
      this.props.isFollowingEnd()
    ) {
      return
    }
    const changedSize = textSizeChanged(saved.viewport.typography, this.props)
    if (changedSize || saved.viewport.width !== layout.viewport.width) {
      this.restore(saved.anchor, changedSize)
    }
  }

  private cancelReflow(): void {
    this.reflow?.stop()
    this.reflow = undefined
    this.resizing = undefined
  }

  getSnapshotBeforeUpdate(previous: Props): Anchor | null {
    const { layout, transcriptKey, unfolded } = this.props
    const before = previous.layout
    const changedFind = previous.unfolded !== unfolded
    const changedSize = textSizeChanged(before?.viewport.typography, this.props)
    const changedWidth =
      before?.viewport.width &&
      layout?.viewport.width &&
      before.viewport.width !== layout.viewport.width
    const hiding = before?.viewport.isVisible && !layout?.viewport.isVisible
    const inset = before?.scrollMargin !== layout?.scrollMargin && this.pendingInset
    const capture = changedFind || changedSize || changedWidth || hiding
    if (
      previous.transcriptKey !== transcriptKey ||
      this.props.navigating ||
      (!capture && !inset) ||
      this.props.isFollowingEnd()
    ) {
      return null
    }
    const pending = this.resizing
    if (
      !changedFind &&
      changedWidth &&
      pending &&
      pending.version === layout.readerInputVersion()
    ) {
      const { anchor } = pending
      if (!('element' in anchor) || anchor.element === anchor.element.ownerDocument.activeElement) {
        return anchor
      }
    }
    if (!capture) {
      return inset && inset.version === layout?.readerInputVersion() ? inset.anchor : null
    }
    // During a width-only resize the virtualizer has already adjusted for rows above the reader.
    return captureNativeChatLayoutAnchor(
      this.props.transcript.current,
      changedFind ? 'find' : hiding ? 'hide' : 'zoom',
      changedWidth && !changedSize
        ? { viewport: before.viewport, virtualItems: layout.virtualItems }
        : before
    )
  }

  componentDidUpdate(
    previous: Props,
    _state: Record<string, never>,
    anchor: Anchor | null = null
  ): void {
    const { layout, transcriptKey, unfolded } = this.props
    const switched = previous.transcriptKey !== transcriptKey
    if (switched || this.props.navigating || previous.unfolded !== unfolded) {
      this.cancelReflow()
      this.pendingInset = null
    } else if (previous.layout?.scrollMargin !== layout?.scrollMargin) {
      this.pendingInset = null
    }
    if (switched || this.props.navigating) {
      this.parked = undefined
      return
    }
    if (layout && !layout.viewport.isVisible) {
      this.cancelReflow()
      if (previous.layout?.viewport.isVisible) {
        this.park(previous, anchor)
      }
      return
    }
    if (this.parked) {
      this.resume()
      return
    }
    const resized =
      previous.layout?.viewport.width !== layout?.viewport.width && previous.unfolded === unfolded
    if (anchor || resized) {
      this.restore(anchor, textSizeChanged(previous.layout?.viewport.typography, this.props))
    } else {
      this.reflow?.measure()
    }
  }

  private restore(anchor: Anchor | null, changedSize: boolean): void {
    const { layout } = this.props
    const transcript = this.props.transcript.current
    const scroll = transcript?.closest<HTMLElement>('[data-native-chat-scroll]')
    if (!anchor) {
      const active = transcript?.ownerDocument.activeElement
      if (
        layout &&
        scroll &&
        active instanceof HTMLElement &&
        transcript?.contains(active) &&
        !this.props.isFollowingEnd()
      ) {
        this.settleReflow(active, scroll, null)
      }
      return
    }
    // The scaled header inset reaches the virtualizer on its next measurement.
    if (layout && changedSize) {
      this.pendingInset =
        transcript &&
        scroll &&
        nativeChatScrollOffsetWithin(transcript, scroll) !== layout.scrollMargin
          ? { anchor, version: layout.readerInputVersion() }
          : null
    }
    if ('element' in anchor) {
      const { element, top } = anchor
      if (
        scroll &&
        transcript?.contains(element) &&
        element === transcript.ownerDocument.activeElement
      ) {
        const version = layout?.readerInputVersion()
        const old = focusTargets.get(element)
        // Fractional row sizes can otherwise add a pixel on every trip across a layout breakpoint.
        const desired =
          old && old.version === version && Math.abs(old.top - top) <= 1 ? old.top : top
        const target = Math.min(Math.max(0, scroll.clientHeight - element.offsetHeight), desired)
        if (version !== undefined) {
          focusTargets.set(element, { top: target, version })
        }
        this.placeElement(element, target)
        this.settleReflow(element, scroll, target)
      }
    } else if (scroll && anchor.rowOffset !== undefined) {
      this.props.restore(anchor.messageId, anchor.offset, anchor.rowOffset)
      this.settleReflow(anchor, scroll, -anchor.offset)
    } else {
      this.props.restore(anchor.messageId, anchor.offset)
    }
  }

  private placeElement(control: HTMLElement, top: number): void {
    // Use the folded member's drawn position. Summing offsetTop inside nested windows rounds at each level.
    const member = control.closest<HTMLElement>('[data-native-chat-bot-fold-member]')
    const inset = member
      ? control.getBoundingClientRect().top - member.getBoundingClientRect().top
      : 0
    this.props.layout?.alignToViewportTop(member ?? control, 'start', inset - top)
  }

  private settleReflow(
    origin: HTMLElement | Extract<Anchor, { messageId: string }>,
    scroll: HTMLElement,
    target: number | null
  ): void {
    const focused = !('messageId' in origin)
    if (target === null && this.reflow) {
      return
    }
    this.cancelReflow()
    const { transcriptKey, unfolded, layout, transcript } = this.props
    const version = layout?.readerInputVersion()
    const nested = 'messageId' in origin || origin.closest('[data-native-chat-bot-fold-member]')
    if (target !== null && version !== undefined) {
      const anchor = 'messageId' in origin ? origin : { element: origin, top: target }
      this.resizing = { anchor, version }
    }
    this.reflow = watchNativeChatReflow(
      nested && target !== null ? transcript.current : null,
      () => {
        const { layout } = this.props
        if (
          !layout?.viewport.isVisible ||
          transcriptKey !== this.props.transcriptKey ||
          unfolded !== this.props.unfolded ||
          this.props.isFollowingEnd() ||
          version !== layout.readerInputVersion()
        ) {
          return 'stop'
        }
        const control =
          'messageId' in origin
            ? scroll.querySelector<HTMLElement>(
                `[data-native-chat-bot-fold-member="${CSS.escape(origin.messageId)}"]`
              )
            : origin
        if (focused && control !== scroll.ownerDocument.activeElement) {
          return 'stop'
        }
        if (!control?.isConnected) {
          if ('messageId' in origin) {
            this.props.restore(origin.messageId, origin.offset, origin.rowOffset)
            return 'moving'
          }
          return 'stop'
        }
        const y = control.getBoundingClientRect().top - scroll.getBoundingClientRect().top
        const max = scroll.clientHeight - control.offsetHeight
        if (
          (focused && max < 0) ||
          (target === null && (y >= scroll.clientHeight || y + control.offsetHeight <= 0))
        ) {
          return 'stop'
        }
        const top =
          !focused && target !== null
            ? Math.max(target, 1 - control.offsetHeight)
            : Math.min(max, Math.max(0, target ?? y))
        if (Math.abs(y - top) <= 0.5) {
          return layout.viewport.width === scroll.clientWidth ? 'stable' : 'moving'
        }
        this.placeElement(control, top)
        return 'moving'
      },
      () => this.cancelReflow()
    )
  }

  render(): ReactNode {
    return this.props.children
  }
}
