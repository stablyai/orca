import { useState, type ReactElement } from 'react'
import { View, type HostInstance } from 'react-native'
import {
  useMobileChatAttentionRead,
  type MobileChatAttentionRead
} from './use-mobile-chat-attention-read'

/** Reads the chat once the end of its last row, where this sits, is on screen. */
export function MobileNativeChatReadMark({
  read
}: {
  read: MobileChatAttentionRead
}): ReactElement {
  const [mark, setMark] = useState<HostInstance | null>(null)
  useMobileChatAttentionRead(read, mark)
  return <View ref={setMark} />
}
