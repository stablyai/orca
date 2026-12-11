// A bot row's "needs you": what its line says, so the row's dot and its folder's count never disagree with it.
import { useLayoutEffect, useSyncExternalStore } from 'react'
import { useBotHostDown } from '@/lib/bot-host-views'
import type { Bot } from '../../../../shared/bot-types'
import { botRowShowsNeedsYou } from '../../../../shared/bots/bot-row-line'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { useBotRowLine } from './BotRowActivityLine'
import { botSidebarEntryKey } from './bot-sidebar-entry-keys'

// Every saved bot's answer, by entry key, read even while its row is folded, hidden or scrolled away.
// Replaced (never mutated) on a change, so it is its own snapshot.
let needing: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function publish(key: string, needsYou: boolean): void {
  if (needing.has(key) === needsYou) {
    return
  }
  const next = new Set(needing)
  if (needsYou) {
    next.add(key)
  } else {
    next.delete(key)
  }
  needing = next
  listeners.forEach((listener) => listener())
}

/** Renders nothing: reads one folder member's row line, as its row would, and reports whether it needs you. */
export function BotNeedsYouProbe({ bot, home }: { bot: Bot; home: FolderWorkspace }): null {
  const offline = useBotHostDown(bot.hostId) !== null
  const row = useBotRowLine(bot, home)
  const key = botSidebarEntryKey(bot)
  const needsYou = botRowShowsNeedsYou(offline, row.line)
  // Before paint, so the first frame already ranks and rings what needs you.
  useLayoutEffect(() => {
    publish(key, needsYou)
  }, [key, needsYou])
  useLayoutEffect(() => () => publish(key, false), [key])
  return null
}

/** Entry keys of probed bots that need you. */
export function useBotsNeedingYou(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => needing
  )
}
