import { useEffect, useState, type ReactElement } from 'react'
import { View, type HostInstance } from 'react-native'
import {
  useMobileChatAttentionRead,
  type MobileChatAttentionRead
} from './use-mobile-chat-attention-read'

/** Reads the chat once the end of its last row, where this sits, is on screen; a parked reader has not seen it. */
export function MobileNativeChatReadMark({
  read
}: {
  read: MobileChatAttentionRead
}): ReactElement {
  const { observationKey } = read
  const [mark, setMark] = useState<HostInstance | null>(null)
  const [seen, setSeen] = useState<string | null>(null)
  useEffect(() => {
    if (!(typeof Element === 'function' && mark instanceof Element)) {
      return
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)?.isIntersecting) {
        observer.disconnect()
        setSeen(observationKey)
      }
    })
    observer.observe(mark)
    return () => {
      observer.disconnect()
      setSeen(null)
    }
  }, [mark, observationKey])
  useMobileChatAttentionRead(read, seen === observationKey)
  return <View ref={setMark} />
}
