import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  validateBotTileState,
  type BotTileLayoutNode,
  type BotTileWindowState
} from '../../../../shared/bots/bot-tile-layout'

const PREFIX = 'orca.bot-tiles.v1:'
const MAX_BYTES = 256_000
const MAX_NODES = 1000
const MAX_DEPTH = 64

type StorageRead = Pick<Storage, 'getItem'>
type StorageWrite = Pick<Storage, 'setItem'>

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseNode(
  value: unknown,
  depth: number,
  count: { value: number }
): BotTileLayoutNode | null {
  if (!record(value) || depth > MAX_DEPTH || ++count.value > MAX_NODES) {
    return null
  }
  if (value.type === 'leaf') {
    const host = typeof value.hostId === 'string' ? parseExecutionHostId(value.hostId) : null
    return host &&
      typeof value.botId === 'string' &&
      value.botId.length > 0 &&
      typeof value.paneId === 'string' &&
      value.paneId.length > 0
      ? { type: 'leaf', paneId: value.paneId, botId: value.botId, hostId: host.id }
      : null
  }
  if (
    value.type !== 'split' ||
    (value.direction !== 'horizontal' && value.direction !== 'vertical') ||
    typeof value.ratio !== 'number' ||
    !Number.isFinite(value.ratio) ||
    value.ratio < 0.15 ||
    value.ratio > 0.85
  ) {
    return null
  }
  const first = parseNode(value.first, depth + 1, count)
  const second = parseNode(value.second, depth + 1, count)
  return first && second
    ? { type: 'split', direction: value.direction, ratio: value.ratio, first, second }
    : null
}

export function decodeBotTileState(raw: string): BotTileWindowState | null {
  if (raw.length > MAX_BYTES) {
    return null
  }
  try {
    const value: unknown = JSON.parse(raw)
    if (
      !record(value) ||
      (value.focusedPaneId !== null && typeof value.focusedPaneId !== 'string')
    ) {
      return null
    }
    const root = value.root === null ? null : parseNode(value.root, 0, { value: 0 })
    if (value.root !== null && root === null) {
      return null
    }
    return validateBotTileState({ root, focusedPaneId: value.focusedPaneId }, () => true)
  } catch {
    return null
  }
}

export function loadBotTileState(
  storage: StorageRead,
  windowKey: string
): BotTileWindowState | null {
  try {
    const raw = storage.getItem(PREFIX + windowKey)
    return raw === null ? null : decodeBotTileState(raw)
  } catch {
    return null
  }
}

export function saveBotTileState(
  storage: StorageWrite,
  windowKey: string,
  state: BotTileWindowState
): void {
  try {
    storage.setItem(PREFIX + windowKey, JSON.stringify(state))
  } catch {
    /* Storage may be unavailable. */
  }
}
