import { Component, createRef } from 'react'
import { View, type HostInstance } from 'react-native'
import {
  createMobileNativeChatDockSlide,
  type MobileNativeChatDockMark
} from './mobile-native-chat-dock-slide'

type Props = {
  scope: string
  /** Names the cards and queued messages in the dock: a new one is a change to move it for. */
  dock: string
  /** Has the transcript note where its rows are, and returns the element they scroll in. */
  markRows: () => unknown
}

/** Goes between a transcript and its dock, and draws there what leaves the dock. */
export class MobileNativeChatDockMotion extends Component<Props> {
  private readonly layer = createRef<HostInstance>()
  private readonly motion = createMobileNativeChatDockSlide(() => this.props.markRows())

  private element(): HTMLElement | null {
    const layer: unknown = this.layer.current
    return layer instanceof HTMLElement ? layer : null
  }

  // Only a snapshot reads the dock while it is still where the reader saw it.
  override getSnapshotBeforeUpdate(previous: Props): MobileNativeChatDockMark | null {
    const layer = this.element()
    return layer && previous.scope === this.props.scope && previous.dock !== this.props.dock
      ? this.motion.mark(layer)
      : null
  }

  override componentDidUpdate(
    previous: Props,
    _state: unknown,
    mark: MobileNativeChatDockMark | null
  ): void {
    const layer = this.element()
    if (previous.scope !== this.props.scope) {
      this.motion.stop()
    } else if (layer && mark) {
      this.motion.slide(layer, mark)
    }
  }

  override componentWillUnmount(): void {
    this.motion.stop()
  }

  override render(): React.JSX.Element {
    return <View ref={this.layer} aria-hidden pointerEvents="none" />
  }
}
