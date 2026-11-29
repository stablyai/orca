// A shared agent clicked before its owner's computer listed it: there is no workspace to open yet (the
// host names its home in that list), so the click is remembered and shown as a loading page, which is a
// view only (no worktree, no tabs, nothing kept). The agent opens the usual way once its host lists it.
import { useSyncExternalStore } from 'react'
import type { Bot } from '../../../shared/bot-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  readBotHostListed,
  readBotHostState,
  readHostBots,
  subscribeToBotChanges
} from './bot-catalog-snapshot'

export type SharedBotPendingOpen = { hostId: ExecutionHostId; botId: string }

let pending: SharedBotPendingOpen | null = null
let stop: (() => void) | null = null
const listeners = new Set<() => void>()

function set(next: SharedBotPendingOpen | null): void {
  pending = next
  listeners.forEach((listener) => listener())
}

/** Forgets the click: another page was chosen, or the agent opened. */
export function endSharedBotPendingOpen(): void {
  stop?.()
  stop = null
  if (pending) {
    set(null)
  }
}

/** The host's own listing of the bot, once it has answered: its real home, ready to open. */
function listedBot(open: SharedBotPendingOpen): Bot | null {
  if (readBotHostState(open.hostId) !== 'live' || !readBotHostListed(open.hostId)) {
    return null
  }
  return readHostBots(open.hostId).find((bot) => bot.id === open.botId) ?? null
}

/**
 * Remembers a click on a shared agent whose host hasn't listed it yet, and opens it with `open` once it
 * has. False for any other bot, which opens as it always did.
 */
export function rememberSharedBotOpen(bot: Bot, open: (bot: Bot) => Promise<boolean>): boolean {
  if (!sharedBotHostOf(bot.hostId)) {
    return false
  }
  endSharedBotPendingOpen()
  const target = { hostId: bot.hostId, botId: bot.id }
  set(target)
  const activeAt = useAppStore.getState().activeWorktreeId
  let handing = false
  const check = (): void => {
    const listed = handing ? null : listedBot(target)
    if (!listed) {
      return
    }
    handing = true
    void open(listed).finally(() => {
      if (pending === target) {
        endSharedBotPendingOpen()
      }
    })
  }
  const stopBots = subscribeToBotChanges(check)
  // Another page chosen meanwhile ends the wait; the hand-off's own activation is that page.
  const stopStore = useAppStore.subscribe((state, previous) => {
    if (
      !handing &&
      (state.activeWorktreeId !== activeAt || state.activeView !== previous.activeView)
    ) {
      endSharedBotPendingOpen()
    }
  })
  stop = () => {
    stopBots()
    stopStore()
  }
  check()
  return true
}

export function readSharedBotPendingOpen(): SharedBotPendingOpen | null {
  return pending
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useSharedBotPendingOpen(): SharedBotPendingOpen | null {
  return useSyncExternalStore(subscribe, readSharedBotPendingOpen, readSharedBotPendingOpen)
}

/** The bot a remembered click waits on, as its row shows it. */
export function useSharedBotPendingBot(): Bot | null {
  const open = useSharedBotPendingOpen()
  const read = (): Bot | null =>
    open ? (readHostBots(open.hostId).find((bot) => bot.id === open.botId) ?? null) : null
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}
