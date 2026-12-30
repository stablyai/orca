import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markBotItemsOpened } from './bot-item-operations'

/** The seen mark as the panel opened: rows changed since keep their dot while it stays open; opening
 *  moves the one mark (shared with the desktop) once this open's first read says where it was (`read`,
 *  null until one lands), and `onSeen` takes where the host moved it. */
export function useBotItemsSeenAtOpen(
  visible: boolean,
  read: { seenEventId: string } | null,
  client: RpcClient | null,
  botId: string,
  onSeen: (seenEventId: string) => void
): string | null {
  const [seenAtOpen, setSeenAtOpen] = useState<string | null>(null)
  const marked = useRef(false)
  if (!visible && seenAtOpen !== null) {
    setSeenAtOpen(null)
  }
  if (visible && seenAtOpen === null && read) {
    setSeenAtOpen(read.seenEventId)
  }
  useEffect(() => {
    if (!visible) {
      marked.current = false
      return
    }
    if (seenAtOpen !== null && !marked.current && client) {
      marked.current = true
      void markBotItemsOpened(client, botId).then((seen) => seen && onSeen(seen))
    }
  }, [visible, seenAtOpen, client, botId, onSeen])
  return seenAtOpen
}
