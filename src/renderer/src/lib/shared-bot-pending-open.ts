// A shared agent clicked before its owner's computer listed it: there is no workspace to open yet (the
// host names its home in that list), so the click is remembered and shown as a loading page, which is a
// view only (no worktree, no tabs, nothing kept). The agent opens the usual way once its host lists it.
import { useSyncExternalStore } from 'react'
import type { Bot } from '../../../shared/bot-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStore } from '@/store'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isSharedBotPlaceholder } from './shared-bot-placeholder'
import { onWorkspaceActivation } from './workspace/activation/workspace-activation-signal'
import { isBotHostAway } from './bot-host-views'
import {
  readBotHostListed,
  readBotHostListFailed,
  readBotHostState,
  readHostBots,
  subscribeToBotChanges
} from './bot-catalog-snapshot'
import { createListenerSet } from '../../../shared/collections/listener-set'

/** How an agent's Home opens: `draft` for its composer; `current` false once the open is no longer
 *  wanted, as when the user went elsewhere while a remembered click was handing off. */
export type BotHomeOpenOptions = {
  draft?: string
  requireHome?: boolean
  current?: () => boolean
  /** Runs before a false result that needs no message: one was shown, or the user has moved on. */
  onQuietStop?: () => void
  rpc?: Parameters<typeof callRuntimeRpc>[3]
}

export type SharedBotPendingOpen = { hostId: ExecutionHostId; botId: string }

let pending: SharedBotPendingOpen | null = null
let pendingRevision = 0
let stop: (() => void) | null = null
const listeners = createListenerSet()

function set(next: SharedBotPendingOpen | null): void {
  pending = next
  if (next) {
    pendingRevision += 1
  }
  listeners.notify()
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

/** The host settled without listing it: away, or its list read failed. The row says so as it does today. */
function settledUnlisted(open: SharedBotPendingOpen): boolean {
  const state = readBotHostState(open.hostId)
  return (
    state === null ||
    isBotHostAway(open.hostId) ||
    (state === 'live' && readBotHostListFailed(open.hostId))
  )
}

/**
 * Remembers a click on a shared agent still connecting for the first time (its row is its share's own),
 * and opens it with `open` once its host lists it. False for any other row, which opens as it always did.
 */
export function rememberSharedBotOpen(
  bot: Bot,
  open: (listed: Bot, current: () => boolean) => Promise<boolean>,
  onResult?: (opened: boolean) => void
): boolean {
  if (
    !sharedBotHostOf(bot.hostId) ||
    readBotHostState(bot.hostId) !== 'connecting' ||
    !isSharedBotPlaceholder(bot)
  ) {
    return false
  }
  endSharedBotPendingOpen()
  const target = { hostId: bot.hostId, botId: bot.id }
  set(target)
  let handing = false
  const check = (): void => {
    if (handing) {
      return
    }
    const listed = listedBot(target)
    if (!listed) {
      if (
        settledUnlisted(target) ||
        (onResult && readBotHostState(target.hostId) === 'live' && readBotHostListed(target.hostId))
      ) {
        endSharedBotPendingOpen()
      }
      return
    }
    handing = true
    void open(listed, () => pending === target)
      .then(
        (opened) => onResult?.(opened),
        (error: unknown) => {
          if (onResult) {
            onResult(false)
          } else {
            console.error('Failed to open remembered shared bot:', error)
          }
        }
      )
      .finally(() => {
        if (pending === target) {
          endSharedBotPendingOpen()
        }
      })
  }
  const stopBots = subscribeToBotChanges(check)
  // Going anywhere ends the wait, a reselect of the page under it included; so does the hand-off.
  const stopActivation = onWorkspaceActivation(endSharedBotPendingOpen)
  const stopStore = useAppStore.subscribe((state, previous) => {
    if (state.activeView !== previous.activeView) {
      endSharedBotPendingOpen()
    }
  })
  stop = () => {
    stopBots()
    stopActivation()
    stopStore()
    if (!handing) {
      onResult?.(false)
    }
  }
  check()
  return true
}

export function readSharedBotPendingOpen(): SharedBotPendingOpen | null {
  return pending
}

export function readSharedBotPendingOpenRevision(): number {
  return pendingRevision
}

export function useSharedBotPendingOpen(): SharedBotPendingOpen | null {
  return useSyncExternalStore(
    listeners.subscribe,
    readSharedBotPendingOpen,
    readSharedBotPendingOpen
  )
}

/** The bot a remembered click waits on, as its row shows it. */
export function useSharedBotPendingBot(): Bot | null {
  const open = useSharedBotPendingOpen()
  const read = (): Bot | null =>
    open ? (readHostBots(open.hostId).find((bot) => bot.id === open.botId) ?? null) : null
  return useSyncExternalStore(subscribeToBotChanges, read, read)
}
