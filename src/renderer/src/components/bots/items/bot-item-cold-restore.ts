// Cold-restore persistence transitions, view outcome guard, reconnect recovery, and group owner sync.
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { track } from '@/diagnostics/telemetry/telemetry'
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
import {
  parseBotRefKey,
  sameStoredOpenItem,
  writeStoredOpenItem,
  type ColdRestorePhase,
  type ColdRestoreState,
  type ColdWalkOpen,
  type StoredOpenItem
} from './bot-item-open-storage'
import type { BotItemViewRead } from './use-bot-item-view'
import type { BotItemWalkController } from './use-bot-item-walk'

export type { ColdRestorePhase, ColdRestoreState }
export type BotItemRestoreResult =
  | 'shown'
  | 'missing'
  | 'forbidden'
  | 'member_removed'
  | 'offline'
  | 'read_failed'

const subscribeToNothing = (): (() => void) => () => {}

export function useWalkColdPersistence<T extends ColdWalkOpen>(
  botKey: string,
  isGroup: boolean,
  liveRef: React.RefObject<T | null>,
  lastPersisted: React.RefObject<StoredOpenItem | null | undefined>,
  commit: (next: T | null) => void,
  settle: (next: T | null) => void
) {
  const commitStored = useCallback(
    (next: StoredOpenItem | null): void => {
      if (lastPersisted.current === undefined || !sameStoredOpenItem(lastPersisted.current, next)) {
        lastPersisted.current = next
        writeStoredOpenItem(botKey, next)
      }
    },
    [botKey, lastPersisted]
  )
  const persistOpen = (uid: string, ownerKey?: string): void => {
    if (!isGroup) {
      commitStored({ uid })
    } else if (ownerKey) {
      commitStored({ uid, ownerKey })
    } else if (lastPersisted.current === undefined || lastPersisted.current?.uid !== uid) {
      commitStored(null)
    }
  }
  const setOwnerKey = useCallback(
    (uid: string, ownerKey: string): void => {
      const prev = liveRef.current
      if (
        !isGroup ||
        prev?.uid !== uid ||
        prev.ownerKey === ownerKey ||
        prev.cold?.phase === 'cold_deferred'
      ) {
        return
      }
      if (prev.cold?.phase === 'cold_pending') {
        const nextStored: StoredOpenItem = { uid, ownerKey }
        const wrote = writeStoredOpenItem(botKey, nextStored, prev.cold.stored)
        if (wrote) {
          lastPersisted.current = nextStored
        }
        commit({
          ...prev,
          ownerKey,
          cold: wrote ? { ...prev.cold, stored: nextStored } : prev.cold
        })
      } else {
        commitStored({ uid, ownerKey })
        commit({ ...prev, ownerKey })
      }
    },
    [botKey, isGroup, liveRef, lastPersisted, commit, commitStored]
  )
  const settleColdRestore = useCallback(
    (result: BotItemRestoreResult): void => {
      const prev = liveRef.current
      if (prev?.cold?.phase !== 'cold_pending') {
        return
      }
      if (!prev.cold.reported) {
        track('bot_item_restore_outcome', { panel: isGroup ? 'group' : 'bot', result })
      }
      if (result === 'shown') {
        commit({ ...prev, cold: { ...prev.cold, phase: 'settled', reported: true } })
      } else if (result === 'offline' || result === 'read_failed') {
        settle({
          ...prev,
          cold: { ...prev.cold, phase: 'cold_deferred', reported: true, reason: result }
        })
      } else {
        if (writeStoredOpenItem(botKey, null, prev.cold.stored)) {
          lastPersisted.current = null
        }
        settle(null)
      }
    },
    [botKey, isGroup, liveRef, lastPersisted, commit, settle]
  )
  const retryColdRestore = useCallback((): void => {
    const prev = liveRef.current
    if (prev?.cold?.phase === 'cold_deferred') {
      commit({ ...prev, cold: { ...prev.cold, phase: 'cold_pending' } })
    }
  }, [liveRef, commit])
  return { commitStored, persistOpen, setOwnerKey, settleColdRestore, retryColdRestore }
}

/** Reports a cold-restored item's outcome and masks transient deleted/error chrome during fallback. */
export function useBotItemColdRestoreOutcome(
  hostId: ExecutionHostId,
  uid: string,
  view: BotItemViewRead,
  onGone?: (uid: string) => void,
  onColdRestoreOutcome?: (result: BotItemRestoreResult) => void
): { view: BotItemViewRead; deleted: boolean } {
  const { item, refreshed, failed, deleted, forbidden } = view
  useEffect(
    () => void (deleted && !onColdRestoreOutcome && onGone?.(uid)),
    [deleted, onColdRestoreOutcome, onGone, uid]
  )
  useEffect(() => {
    const outcome: BotItemRestoreResult | null = !onColdRestoreOutcome
      ? null
      : forbidden
        ? 'forbidden'
        : deleted
          ? 'missing'
          : failed
            ? isBotHostAway(hostId)
              ? 'offline'
              : 'read_failed'
            : refreshed && item
              ? 'shown'
              : null
    if (onColdRestoreOutcome && outcome) {
      onColdRestoreOutcome(outcome)
    }
  }, [onColdRestoreOutcome, forbidden, deleted, failed, refreshed, item, hostId])
  return onColdRestoreOutcome && (deleted || failed || forbidden)
    ? { view: { ...view, failed: false, deleted: false }, deleted: false }
    : { view, deleted }
}

/** Settles offline single-bot cold restores and retries deferred ones once the host comes back live. */
export function useColdRestoreReconnect(
  hostId: ExecutionHostId | null,
  walk: Pick<
    BotItemWalkController,
    'coldPhase' | 'coldDeferredReason' | 'settleColdRestore' | 'retryColdRestore'
  >,
  coldOffline = false
): void {
  const { coldPhase, coldDeferredReason, settleColdRestore, retryColdRestore } = walk
  const active = coldPhase === 'cold_deferred' && hostId !== null
  const state = useSyncExternalStore(active ? subscribeToBotChanges : subscribeToNothing, () =>
    active ? readBotHostState(hostId) : null
  )
  const sawDown = useRef(false)
  useEffect(() => {
    if (coldOffline) {
      settleColdRestore('offline')
    } else if (!active) {
      sawDown.current = false
    } else {
      if (coldDeferredReason === 'offline' || state !== 'live') {
        sawDown.current = true
      }
      if (state === 'live' && sawDown.current) {
        sawDown.current = false
        retryColdRestore()
      }
    }
  }, [coldOffline, settleColdRestore, active, state, coldDeferredReason, retryColdRestore])
}

function readMissingColdHostResult(hostId: ExecutionHostId | null): BotItemRestoreResult | null {
  if (hostId === null) {
    return null
  }
  const state = readBotHostState(hostId)
  if (state === null) {
    return isBotHostListingHydrated() ? 'offline' : null
  }
  if (state === 'offline' || state === 'full') {
    return 'offline'
  }
  return state === 'connecting'
    ? null
    : readBotHostListed(hostId)
      ? 'member_removed'
      : readBotHostListFailed(hostId)
        ? 'read_failed'
        : null
}

/** Resolves a group panel's open item owner from list/walk state and settles missing cold owners. */
export function useGroupOpenItemOwner(
  group: BotGroup,
  walk: BotItemWalkController,
  members: readonly Bot[],
  rowBot: Bot | null,
  openOwner: GroupItemOwner | null,
  setOpenOwner: (next: GroupItemOwner | null) => void
): { owner: GroupItemOwner | null; listed: Bot | null; openBot: Bot | null } {
  const { uid: openUid, ownerKey, coldPhase, settleColdRestore, setOwnerKey } = walk
  const walkOwner = parseBotRefKey(ownerKey)
  const coldOwner = coldPhase === 'cold_pending' ? walkOwner : null
  const owner = openOwner?.uid === openUid ? openOwner : null
  const rawListed = rowBot && owner?.replaced !== botRefKey(rowBot) ? rowBot : null
  const listed =
    rawListed && (!coldOwner || rawListed.hostId === coldOwner.hostId) ? rawListed : null
  const effectiveOwner = owner ?? (openUid && coldOwner ? { uid: openUid, ...coldOwner } : null)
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
  useEffect(() => {
    if (openUid && openBotKey) {
      setOwnerKey(openUid, openBotKey)
    }
  }, [openUid, openBotKey, setOwnerKey])
  const missingCold = coldPhase === 'cold_pending' && openUid !== null && openBot === null
  const hostId = missingCold ? (parseExecutionHostId(effectiveOwner?.hostId)?.id ?? null) : null
  const hostResult = useSyncExternalStore(
    hostId === null ? subscribeToNothing : subscribeToBotChanges,
    () => readMissingColdHostResult(hostId)
  )
  const targetKey =
    hostId && effectiveOwner?.botId ? botRefKey({ hostId, id: effectiveOwner.botId }) : null
  const configured = targetKey !== null && groupMemberKeys(group).includes(targetKey)
  useEffect(() => {
    const result = !missingCold ? null : !targetKey || !configured ? 'member_removed' : hostResult
    if (result) {
      settleColdRestore(result)
    }
  }, [missingCold, targetKey, configured, hostResult, settleColdRestore])
  useColdRestoreReconnect(walkOwner?.hostId ?? null, walk)
  return { owner, listed, openBot }
}
