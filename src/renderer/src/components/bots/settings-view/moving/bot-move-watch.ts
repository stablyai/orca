// Moves this computer drives, read for the settings view and followed once a bot lives elsewhere.
import { useEffect, useSyncExternalStore } from 'react'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { readBots } from '@/lib/bot-catalog'
import { botRefKey, callBotRpc, isSameBot, ownBotHost, type BotRef } from '@/lib/bot-hosts'
import { openBotSettings } from '@/lib/bots/settings/bot-settings-open'
import {
  botSettingsKey,
  readBotSettingsPlace,
  setBotSettingsPlace,
  type BotSettingsPage
} from '@/lib/bots/settings/bot-settings-place'
import { createListenerSet } from '#shared/collections/listener-set'
import type { BotMoveProgress } from '#shared/bots/moving/bot-move'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { saveFolders } from '../../folders/bot-folder-storage'
import { isBotPin, saveBotPins } from '../../sidebar/ordering/bot-pins'

const POLL_MS = 1000
/** Reads made for a moved bot this window doesn't list, such as one whose server is off. */
const MAX_WAITS = 30
const listeners = createListenerSet()
const followed = new Set<string>()
const watched = new Set<string>()
let waits = 0
let moves: readonly BotMoveProgress[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let reads = 0

/** The computer as a move names it: null is this one, undefined one a bot can't move from. */
export function botMoveComputerOf(hostId: ExecutionHostId): string | null | undefined {
  const host = parseRoutableExecutionHostId(hostId)
  return host?.kind === 'local' ? null : host?.kind === 'runtime' ? host.environmentId : undefined
}

const hostOf = (computer: string | null): ExecutionHostId =>
  computer === null ? LOCAL_EXECUTION_HOST_ID : toRuntimeExecutionHostId(computer)

export function isBotMoveActive(move: BotMoveProgress | null): boolean {
  return move !== null && move.state !== 'done'
}

/** Another page of the bot's settings, wherever they stand open. */
export function showBotSettingsPage(bot: BotRef, page: BotSettingsPage): void {
  const botKey = botSettingsKey(bot)
  for (const host of ['panel', 'page'] as const) {
    if (readBotSettingsPlace(host)?.botKey === botKey) {
      setBotSettingsPlace(host, { botKey, page })
    }
  }
}

/** While its page shows a move; the page closing because the bot left still counts. */
export function watchBotMove(moveId: string, bot: BotRef): () => void {
  watched.add(moveId)
  return () => {
    if (readBots().some((entry) => isSameBot(entry, bot))) {
      watched.delete(moveId)
    }
  }
}

/** The moved bot takes its old row's folder, order and pin, and settings its owner was watching open
 *  on it. False while this window doesn't list it yet. */
function follow(move: BotMoveProgress): boolean {
  if (move.state !== 'done' || !move.newBotId || followed.has(move.id)) {
    return true
  }
  const before: BotRef = { id: move.botId, hostId: hostOf(move.from) }
  const after: BotRef = { id: move.newBotId, hostId: hostOf(move.to) }
  if (!readBots().some((bot) => isSameBot(bot, after))) {
    return false
  }
  followed.add(move.id)
  const [oldKey, newKey] = [botRefKey(before), botRefKey(after)]
  const swap = (keys: readonly string[]): string[] =>
    keys.filter((key) => key !== newKey).map((key) => (key === oldKey ? newKey : key))
  void saveFolders((layout) =>
    layout.loose.includes(oldKey) || layout.folders.some(({ keys }) => keys.includes(oldKey))
      ? {
          folders: layout.folders.map((folder) => ({ ...folder, keys: swap(folder.keys) })),
          loose: swap(layout.loose)
        }
      : layout
  )
  if (isBotPin(oldKey)) {
    saveBotPins(({ keys }) => ({ keys: swap(keys) }))
  }
  if (watched.delete(move.id)) {
    openBotSettings(after, 'computer')
  }
  return true
}

function publish(next: readonly BotMoveProgress[]): void {
  moves = next
  const unlisted = next.filter((move) => !follow(move)).length > 0
  listeners.notify()
  clearTimeout(timer)
  const active = next.some(isBotMoveActive)
  waits = active || !unlisted ? 0 : waits + 1
  if (active || (unlisted && waits <= MAX_WAITS)) {
    timer = setTimeout(() => void readBotMoves(), POLL_MS)
  }
}

/** Reads the list; an answer overtaken by a later call is dropped. */
async function readBotMoves(): Promise<void> {
  const read = ++reads
  try {
    const { moves: next } = await callBotRpc(ownBotHost(), 'bots.move.list')
    if (read === reads) {
      publish(next)
    }
  } catch {
    if (read === reads) {
      publish(moves)
    }
  }
}

export async function startBotMove(input: {
  botId: string
  from: string | null
  to: string | null
  schedulesOn: boolean
}): Promise<void> {
  const { move } = await callBotRpc(ownBotHost(), 'bots.move.start', input)
  reads += 1
  publish([...moves.filter(({ id }) => id !== move.id), move])
}

export async function actOnBotMove(
  moveId: string,
  action: 'retry' | 'cancel' | 'dismiss'
): Promise<void> {
  const { moves: next } = await callBotRpc(ownBotHost(), 'bots.move.act', { moveId, action })
  reads += 1
  publish(next)
}

function moveOf(bot: BotRef): BotMoveProgress | null {
  const computer = botMoveComputerOf(bot.hostId)
  return (
    moves.find(
      ({ botId, from, state }) => botId === bot.id && from === computer && state !== 'done'
    ) ??
    moves.find(({ newBotId, to }) => newBotId === bot.id && to === computer) ??
    null
  )
}

/** The bot's move, from either of its two computers; null when this computer drives none. */
export function useBotMove(bot: BotRef): BotMoveProgress | null {
  useEffect(() => {
    if (!isPairedWebClientWindow()) {
      void readBotMoves()
    }
  }, [])
  return useSyncExternalStore(listeners.subscribe, () => moveOf(bot))
}
