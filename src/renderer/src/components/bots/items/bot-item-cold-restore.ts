// Cold-start persistence and resolution helpers for reopening the last-viewed bot or group item.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  isBotHostListingHydrated,
  readBotHostListFailed,
  readBotHostListed,
  readBotHostState,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { isBotHostAway } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { GroupItemOwner } from '../bot-group-items-scope'
import { groupMemberKeys } from '../bot-group-members-dialog-roster'
import type { BotItemViewRead } from './use-bot-item-view'
import type { BotItemWalkController } from './use-bot-item-walk'

export const OPEN_BOT_ITEM_STORAGE_KEY = 'orca.bots.openItem.v1'
const MAX_STORED_OPEN_ITEMS = 64

export type BotItemRestoreResult =
  | 'shown'
  | 'missing'
  | 'forbidden'
  | 'member_removed'
  | 'offline'
  | 'read_failed'

export type StoredOpenItem = { uid: string; ownerKey?: string }
type StoredOpenItemMap = Record<string, StoredOpenItem>

export const isGroupWalkKey = (botKey: string): boolean => botKey.startsWith('group:')

const isValidStoredUid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !/^\d+$/.test(value)

const isValidStoredOwnerKey = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false
  }
  const sep = value.indexOf('\u0000')
  return sep > 0 && sep < value.length - 1
}

function parseBotRefKey(key: string): { hostId: ExecutionHostId; botId: string } | null {
  const sep = key.indexOf('\u0000')
  if (sep <= 0 || sep >= key.length - 1) {
    return null
  }
  const hostId = parseExecutionHostId(key.slice(0, sep))?.id
  if (!hostId) {
    return null
  }
  return { hostId, botId: key.slice(sep + 1) }
}

function parseStoredOpenItems(raw: string | null): StoredOpenItemMap {
  if (!raw) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {}
    }
    const next: StoredOpenItemMap = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        continue
      }
      const uid: unknown = Reflect.get(value, 'uid')
      const ownerKey: unknown = Reflect.get(value, 'ownerKey')
      if (!isValidStoredUid(uid)) {
        continue
      }
      if (isGroupWalkKey(key)) {
        if (!isValidStoredOwnerKey(ownerKey) || !parseBotRefKey(ownerKey)) {
          continue
        }
        next[key] = { uid, ownerKey }
      } else {
        next[key] = { uid }
      }
    }
    return next
  } catch {
    return {}
  }
}

export function readStoredOpenItem(botKey: string): StoredOpenItem | null {
  try {
    return (
      parseStoredOpenItems(window.localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY))[botKey] ?? null
    )
  } catch {
    return null
  }
}

export function writeStoredOpenItem(botKey: string, value: StoredOpenItem | null): void {
  try {
    const current = parseStoredOpenItems(window.localStorage.getItem(OPEN_BOT_ITEM_STORAGE_KEY))
    const existing = current[botKey]
    if (value === null) {
      if (!existing) {
        return
      }
      delete current[botKey]
      if (Object.keys(current).length === 0) {
        window.localStorage.removeItem(OPEN_BOT_ITEM_STORAGE_KEY)
      } else {
        window.localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, JSON.stringify(current))
      }
      return
    }
    if (!isValidStoredUid(value.uid)) {
      return
    }
    const group = isGroupWalkKey(botKey)
    if (group && !isValidStoredOwnerKey(value.ownerKey)) {
      return
    }
    const normalized: StoredOpenItem = group
      ? { uid: value.uid, ownerKey: value.ownerKey }
      : { uid: value.uid }
    if (existing?.uid === normalized.uid && existing?.ownerKey === normalized.ownerKey) {
      return
    }
    delete current[botKey]
    current[botKey] = normalized
    const keys = Object.keys(current)
    if (keys.length > MAX_STORED_OPEN_ITEMS) {
      for (const oldest of keys.slice(0, keys.length - MAX_STORED_OPEN_ITEMS)) {
        delete current[oldest]
      }
    }
    window.localStorage.setItem(OPEN_BOT_ITEM_STORAGE_KEY, JSON.stringify(current))
  } catch {
    // Blocked or full storage leaves the in-session walk working.
  }
}

/** Reports the first authoritative cold-restore outcome once and suppresses transient failure UI. */
export function useBotItemColdRestoreOutcome(
  hostId: ExecutionHostId,
  uid: string,
  view: BotItemViewRead,
  onGone?: (uid: string) => void,
  onColdRestoreOutcome?: (result: BotItemRestoreResult) => void
): { view: BotItemViewRead; deleted: boolean } {
  const reported = useRef(false)
  const { item, refreshed, failed, deleted, forbidden } = view
  useEffect(
    () => void (deleted && !onColdRestoreOutcome && onGone?.(uid)),
    [deleted, onColdRestoreOutcome, onGone, uid]
  )
  useEffect(() => {
    if (!onColdRestoreOutcome || reported.current) {
      return
    }
    if (forbidden) {
      reported.current = true
      onColdRestoreOutcome('forbidden')
    } else if (deleted) {
      reported.current = true
      onColdRestoreOutcome('missing')
    } else if (failed) {
      reported.current = true
      onColdRestoreOutcome(isBotHostAway(hostId) ? 'offline' : 'read_failed')
    } else if (refreshed && item) {
      reported.current = true
      onColdRestoreOutcome('shown')
    }
  }, [onColdRestoreOutcome, forbidden, deleted, failed, refreshed, item, hostId])
  if (onColdRestoreOutcome && (deleted || failed || forbidden)) {
    return { view: { ...view, failed: false, deleted: false }, deleted: false }
  }
  return { view, deleted }
}

type ColdHostStatus = 'pending' | 'live_listed' | 'live_failed' | 'offline'

const subscribeToNothing = (): (() => void) => () => {}

function readColdHostStatus(hostId: ExecutionHostId): ColdHostStatus {
  const state = readBotHostState(hostId)
  if (state === null) {
    return isBotHostListingHydrated() ? 'offline' : 'pending'
  }
  if (state === 'connecting') {
    return 'pending'
  }
  if (state === 'offline' || state === 'full') {
    return 'offline'
  }
  if (readBotHostListed(hostId)) {
    return 'live_listed'
  }
  if (readBotHostListFailed(hostId)) {
    return 'live_failed'
  }
  return 'pending'
}

/** Resolves a group panel's open item owner, persists it once known, and settles missing cold owners. */
export function useGroupOpenItemOwner(
  group: BotGroup,
  walk: BotItemWalkController,
  members: readonly Bot[],
  rowBot: Bot | null,
  openOwner: GroupItemOwner | null,
  setOpenOwner: (next: GroupItemOwner | null) => void
): { owner: GroupItemOwner | null; listed: Bot | null; openBot: Bot | null } {
  const { uid: openUid, coldRestored, restoredOwnerKey, settleColdRestore, syncOwnerKey } = walk
  const coldOwner = coldRestored && restoredOwnerKey ? parseBotRefKey(restoredOwnerKey) : null
  const owner = openOwner?.uid === openUid ? openOwner : null
  const rawListed = rowBot && owner?.replaced !== botRefKey(rowBot) ? rowBot : null
  const listed =
    rawListed && (!coldOwner || rawListed.hostId === coldOwner.hostId) ? rawListed : null
  const effectiveOwner =
    owner ??
    (openUid && coldOwner
      ? { uid: openUid, hostId: coldOwner.hostId, botId: coldOwner.botId }
      : null)
  const openBot =
    listed ??
    (effectiveOwner &&
      members.find(
        (bot) =>
          bot.id === effectiveOwner.botId &&
          (effectiveOwner.hostId === undefined || bot.hostId === effectiveOwner.hostId)
      )) ??
    null
  if (openUid === null && openOwner) {
    setOpenOwner(null)
  } else if (
    openUid &&
    listed &&
    (!owner?.listed || owner.botId !== listed.id || owner.hostId !== listed.hostId)
  ) {
    setOpenOwner({ uid: openUid, hostId: listed.hostId, botId: listed.id, listed: true })
  } else if (openUid && openBot && !owner) {
    setOpenOwner({ uid: openUid, hostId: openBot.hostId, botId: openBot.id })
  }
  const openBotKey = openBot ? botRefKey(openBot) : null
  useEffect(() => syncOwnerKey(openUid, openBotKey), [openUid, openBotKey, syncOwnerKey])
  const missingCold = coldRestored && openUid !== null && openBot === null
  const hostId = missingCold ? (parseExecutionHostId(effectiveOwner?.hostId)?.id ?? null) : null
  const read = (): ColdHostStatus | null => (hostId === null ? null : readColdHostStatus(hostId))
  const hostStatus = useSyncExternalStore(
    hostId === null ? subscribeToNothing : subscribeToBotChanges,
    read,
    read
  )
  const targetKey =
    hostId && effectiveOwner?.botId ? botRefKey({ hostId, id: effectiveOwner.botId }) : null
  const configured = targetKey !== null && groupMemberKeys(group).includes(targetKey)
  useEffect(() => {
    if (!missingCold) {
      return
    }
    if (!targetKey || !configured || hostStatus === 'live_listed') {
      settleColdRestore('member_removed')
    } else if (hostStatus === 'offline') {
      settleColdRestore('offline')
    } else if (hostStatus === 'live_failed') {
      settleColdRestore('read_failed')
    }
  }, [missingCold, targetKey, configured, hostStatus, settleColdRestore])
  return { owner, listed, openBot }
}

/** Falls back to Home and keeps the saved hint when a cold-restored single-bot host is offline. */
export function useColdOfflineFallback(
  offline: boolean,
  settleColdRestore: (result: BotItemRestoreResult) => void
): void {
  useEffect(() => {
    if (offline) {
      settleColdRestore('offline')
    }
  }, [offline, settleColdRestore])
}
