// The bot readers' reports, applied at most once a frame: reads landing apart (one IPC reply each) would
// otherwise each render the inbox and rerun its prune.
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import { withBotItemsNeedingYou, type BotItemsByBot } from './activity-inbox-bot-item-reads'

export function useBotItemsByBot(): [
  BotItemsByBot,
  (key: string, value: BotItemsNeedingYou | undefined) => void
] {
  const [itemsByBot, setItemsByBot] = useState<BotItemsByBot>(() => new Map())
  // Last report per bot wins, a removal (`undefined`) included.
  const pending = useRef(new Map<string, BotItemsNeedingYou | undefined>())
  const frame = useRef<number | null>(null)
  const mounted = useRef(false)
  const flush = useCallback(() => {
    frame.current = null
    if (pending.current.size === 0) {
      return
    }
    const reports = [...pending.current]
    pending.current.clear()
    setItemsByBot((previous) =>
      reports.reduce((map, [key, value]) => withBotItemsNeedingYou(map, key, value), previous)
    )
  }, [])
  useEffect(() => {
    mounted.current = true
    // The readers' first reports (kept lists) came in this commit's effects: shown now, not a frame later.
    flush()
    return () => {
      mounted.current = false
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current)
        frame.current = null
      }
    }
  }, [flush])
  const onItems = useCallback(
    (key: string, value: BotItemsNeedingYou | undefined) => {
      pending.current.set(key, value)
      if (mounted.current && frame.current === null) {
        frame.current = requestAnimationFrame(flush)
      }
    },
    [flush]
  )
  return [itemsByBot, onItems]
}
