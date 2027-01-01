import { Component } from 'react'
import { Platform } from 'react-native'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'

type Props = {
  children?: React.ReactNode
  roots?: MobileNativeChatScrollRoots
  rowKeys: Pick<MobileNativeChatRowKeys, 'scope'>
  /** How rows draw (tools shown, text size); a change regroups every open box. */
  layoutKey?: string
}

// Use getSnapshotBeforeUpdate to capture nested scroll boxes before DOM changes, then restore deepest first.
export class MobileNativeChatScrollRootsBoundary extends Component<Props> {
  getSnapshotBeforeUpdate(previous: Props): null {
    if (
      Platform.OS === 'web' &&
      previous.rowKeys.scope === this.props.rowKeys.scope &&
      this.props.roots?.hasRoots()
    ) {
      this.props.roots.capture(previous.layoutKey !== this.props.layoutKey)
    }
    return null
  }

  componentDidMount(): void {
    if (this.props.roots?.hasRoots()) {
      this.props.roots.restoreAll()
    }
  }

  componentDidUpdate(previous: Props): void {
    const { roots } = this.props
    if (!roots) {
      return
    }
    try {
      if (roots.hasRoots()) {
        roots.restoreAll(previous.layoutKey !== this.props.layoutKey, false)
      }
    } finally {
      roots.releaseHold()
    }
  }

  render(): React.ReactNode {
    return this.props.children ?? null
  }
}
