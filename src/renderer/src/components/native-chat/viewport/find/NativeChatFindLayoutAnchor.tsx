import { Component, type ReactNode } from 'react'

type Anchor = { messageId: string; offset: number }
type Props = {
  unfolded: boolean
  transcript: React.RefObject<HTMLDivElement | null>
  isFollowingEnd: () => boolean
  restore: (messageId: string, offset: number) => void
  children: ReactNode
}

/** Capture the reader's position before Find replaces the folded layout. */
export class NativeChatFindLayoutAnchor extends Component<
  Props,
  Record<string, never>,
  Anchor | null
> {
  getSnapshotBeforeUpdate(previous: Props): Anchor | null {
    const transcript = this.props.transcript.current
    const scroll = transcript?.closest('[data-native-chat-scroll]')
    if (
      !transcript ||
      !scroll ||
      previous.unfolded === this.props.unfolded ||
      this.props.isFollowingEnd()
    ) {
      return null
    }
    const top = scroll.getBoundingClientRect().top
    for (const row of transcript.querySelectorAll<HTMLElement>(
      ':scope > [data-native-chat-row-key]'
    )) {
      if (row.getBoundingClientRect().bottom <= top) {
        continue
      }
      const member = [
        ...row.querySelectorAll<HTMLElement>('[data-native-chat-bot-fold-member]')
      ].find((element) => element.getBoundingClientRect().bottom > top)
      const anchor = member && member.getBoundingClientRect().top <= top ? member : row
      const messageId =
        anchor.dataset.nativeChatBotFoldMember ??
        row.dataset.nativeChatMessageId ??
        row.dataset.nativeChatRowKey
      return messageId ? { messageId, offset: top - anchor.getBoundingClientRect().top } : null
    }
    return null
  }

  componentDidUpdate(
    _previous: Props,
    _state: Record<string, never>,
    anchor: Anchor | null = null
  ): void {
    if (anchor) {
      this.props.restore(anchor.messageId, anchor.offset)
    }
  }

  render(): ReactNode {
    return this.props.children
  }
}
