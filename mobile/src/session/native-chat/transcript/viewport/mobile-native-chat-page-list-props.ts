import type { ReactElement, Ref } from 'react'
import type { NativeScrollEvent, NativeSyntheticEvent, StyleProp, ViewStyle } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import type { ResolveRowDisclosure } from './mobile-native-chat-windowing'
import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'

export type MobileNativeChatPageListProps = {
  itemJump?: MobileNativeChatItemJump
  roots?: MobileNativeChatScrollRoots
  ref: Ref<MobileNativeChatListHandle>
  isFollowing: () => boolean
  onEndDistance: (fromEnd: number, byReader: boolean) => void
  /** The reader is back where they left `scope`, away from its tail. */
  onPlaceRestored: (scope: string) => void
  rows: readonly NativeChatMessage[]
  rowKeys: Pick<MobileNativeChatRowKeys, 'scope' | 'keyOf' | 'current' | 'placement'>
  renderItem: (row: { item: NativeChatMessage; index: number }) => ReactElement
  runs?: ReadonlyMap<number, readonly NativeChatMessage[]>
  resolveRow?: ResolveRowDisclosure
  // Regrouping changes layout, so preserve the reading place through the update.
  layoutKey: string
  contentContainerStyle: StyleProp<ViewStyle>
  header: ReactElement | null
  footer: ReactElement | null
  emptyStateView: ReactElement | null
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onNearTop?: () => void
  /** The turn a send pinned is still running. */
  pinnedTurn?: () => boolean
  onSendPinned?: () => void
}
