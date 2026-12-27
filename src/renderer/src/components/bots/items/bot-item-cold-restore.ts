// Cold-restore persistence transitions, view outcome guard, reconnect recovery, and group owner sync.
import { useEffect, useRef, useSyncExternalStore } from 'react'
import {
  isBotHostListingHydrated,
  readBotHostListFailed,
  readBotHostListed,
  readBotHostState,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import { onBotHostCameBack, useBotHostLinkReadFailed } from '@/lib/bot-host-link-read'
import { isBotHostAway } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotGroup } from '../../../../../shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GroupItemOwner } from '../groups/bot-group-items-scope'
import { groupMemberKeys } from '../groups/bot-group-members-dialog-roster'
import type { BotGroupItems } from '../groups/use-bot-group-items'
import { parseBotRefKey } from './opening/bot-item-open-storage'
import type { BotItemViewRead } from './use-bot-item-view'
import type { BotItemWalkController } from './use-bot-item-walk'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export type BotItemRestoreResult =
  | 'shown'
  | 'missing'
  | 'forbidden'
  | 'member_removed'
  | 'offline'
  | 'read_failed'

/** Reports a cold-restored item's outcome and masks transient deleted/error chrome during fallback. */
export function useBotItemColdRestoreOutcome(
  hostId: ExecutionHostId,
  uid: string,
  view: BotItemViewRead,
  onGone?: (uid: string) => void,
  onColdRestoreOutcome?: (result: BotItemRestoreResult) => void
): BotItemViewRead {
  const { item, refreshed, failed, deleted, forbidden } = view
  useEffect(() => {
    if (!onColdRestoreOutcome) {
      if (deleted) {
        onGone?.(uid)
      }
    } else if (forbidden || deleted) {
      onColdRestoreOutcome(forbidden ? 'forbidden' : 'missing')
    } else if (failed) {
      onColdRestoreOutcome(isBotHostAway(hostId) ? 'offline' : 'read_failed')
    } else if (refreshed && item) {
      onColdRestoreOutcome('shown')
    }
  }, [onColdRestoreOutcome, onGone, uid, forbidden, deleted, failed, refreshed, item, hostId])
  return onColdRestoreOutcome && (deleted || failed || forbidden)
    ? { ...view, failed: false, deleted: false }
    : view
}

/** Settles offline single-bot cold restores and retries deferred ones once the host comes back live. */
export function useColdRestoreReconnect(
  hostId: ExecutionHostId | null,
  walk: BotItemWalkController,
  coldOffline = false
): void {
  const { coldPhase, coldDeferredReason, settleColdRestore, retryColdRestore } = walk
  const active = coldPhase === 'cold_deferred' && hostId !== null
  const state = useSyncExternalStore(active ? subscribeToBotChanges : subscribeToNothing, () =>
    active ? readBotHostState(hostId) : null
  )
  useEffect(() => {
    if (!active) {
      return
    }
    return onBotHostCameBack((recovered) => {
      if (recovered === hostId) {
        retryColdRestore()
      }
    })
  }, [active, hostId, retryColdRestore])
  const sawDown = useRef(false)
  useEffect(() => {
    if (coldOffline) {
      settleColdRestore('offline')
    } else if (
      active &&
      state === 'live' &&
      (sawDown.current || coldDeferredReason === 'offline')
    ) {
      retryColdRestore()
    }
    sawDown.current = active && state !== 'live'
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

/**
 * Checks whether a saved `ownerKey` (in this viewer's host namespace) can still belong to `group`:
 * - Local groups (`hostId === 'local'`) use this computer's exact `environmentId`s.
 * - Foreign groups (`hostId !== 'local'`) match own-host members on `group.members` and remote
 *   members by `botId` on `group.remoteMembers` so a removed offline remote member settles
 *   immediately as `member_removed` instead of staying deferred.
 */
export function isGroupOwnerStillInRoster(
  group: Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId?: ExecutionHostId },
  ownerKey: string | null,
  resolvedMemberKeys?: readonly string[]
): boolean {
  if (ownerKey === null) {
    return false
  }
  if (resolvedMemberKeys?.includes(ownerKey)) {
    return true
  }
  const parsed = parseBotRefKey(ownerKey)
  if (!parsed) {
    return false
  }
  if (group.hostId === LOCAL_EXECUTION_HOST_ID) {
    return groupMemberKeys(group).includes(ownerKey)
  }
  if (parsed.hostId === group.hostId) {
    return group.members.some((member) => member.botId === parsed.botId)
  }
  return (group.remoteMembers ?? []).some((member) => member.botId === parsed.botId)
}

/** Whether `group` has any known member on `hostId` in this viewer's namespace. */
export function groupHasAnyMemberOnHost(
  group: Pick<BotGroup, 'members' | 'remoteMembers'> & { hostId?: ExecutionHostId },
  hostId: ExecutionHostId | null,
  resolvedMemberKeys?: readonly string[]
): boolean {
  if (hostId === null) {
    return false
  }
  if (resolvedMemberKeys?.some((key) => parseBotRefKey(key)?.hostId === hostId)) {
    return true
  }
  if (group.hostId === LOCAL_EXECUTION_HOST_ID) {
    return groupMemberKeys(group).some((key) => parseBotRefKey(key)?.hostId === hostId)
  }
  return hostId === group.hostId && group.members.length > 0
}

/** Resolves a group panel's open item owner from list/walk state and settles missing cold owners. */
export function useGroupOpenItemOwner(
  group: BotGroup,
  walk: BotItemWalkController,
  members: readonly Bot[],
  rowBot: Bot | null,
  openOwner: GroupItemOwner | null,
  setOpenOwner: (next: GroupItemOwner | null) => void,
  reads: readonly Pick<BotGroupItems['reads'][number], 'bot' | 'state' | 'offline'>[]
): { owner: GroupItemOwner | null; listed: Bot | null; openBot: Bot | null } {
  const { uid: openUid, ownerKey, coldPhase, settleColdRestore, setOwnerKey } = walk
  const walkOwner = parseBotRefKey(ownerKey)
  const owner = openOwner?.uid === openUid ? openOwner : null
  const rowBotKey = rowBot ? botRefKey(rowBot) : null
  const rawListed = rowBot && owner?.replaced !== rowBotKey ? rowBot : null
  const resolvedMemberKeys = members.map(botRefKey)
  const ownerInRoster = isGroupOwnerStillInRoster(group, ownerKey, resolvedMemberKeys)
  const listed =
    rawListed &&
    rowBotKey !== null &&
    (coldPhase !== 'cold_pending' ||
      (ownerKey !== null &&
        rawListed.hostId === walkOwner?.hostId &&
        isGroupOwnerStillInRoster(group, rowBotKey, resolvedMemberKeys) &&
        (rowBotKey === ownerKey || !ownerInRoster)))
      ? rawListed
      : null
  const effectiveOwner =
    owner ??
    (walkOwner && (coldPhase === 'cold_pending' || !isBotHostAway(walkOwner.hostId))
      ? walkOwner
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
  useEffect(() => {
    if (openUid && openBotKey) {
      setOwnerKey(openUid, openBotKey)
    }
  }, [openUid, openBotKey, setOwnerKey])
  const missingCold = coldPhase === 'cold_pending' && openUid !== null && openBot === null
  const hostId = missingCold ? (walkOwner?.hostId ?? null) : null
  const catalogResult = useSyncExternalStore(
    hostId === null ? subscribeToNothing : subscribeToBotChanges,
    () => readMissingColdHostResult(hostId)
  )
  // A paired host with a kept list stays unlisted even if its first refresh fails.
  const failed = useBotHostLinkReadFailed(catalogResult === null ? hostId : null)
  const hostResult = failed ? 'read_failed' : catalogResult
  const offlineRow =
    (missingCold || walk.coldDeferredReason === 'offline') &&
    reads.some((read) => read.bot.hostId === walkOwner?.hostId && read.offline)
  let result = hostResult
  if (missingCold && ownerKey && !ownerInRoster) {
    if (!groupHasAnyMemberOnHost(group, hostId, resolvedMemberKeys)) {
      result = 'member_removed'
    } else if (hostResult === 'member_removed') {
      const rows = reads.filter((read) => read.bot.hostId === hostId)
      if (offlineRow) {
        result = 'offline'
      } else if (rows.some((read) => read.state === 'failed')) {
        result = 'read_failed'
      } else if (
        rows.length < members.filter((bot) => bot.hostId === hostId).length ||
        rows.some((read) => read.state === 'loading')
      ) {
        result = null
      }
    }
  }
  useEffect(() => {
    if (missingCold && result) {
      settleColdRestore(result)
    }
  }, [missingCold, result, settleColdRestore])
  const { retryColdRestore } = walk
  const deferred = coldPhase === 'cold_deferred' && walk.coldDeferredReason === 'read_failed'
  const failedHostRead =
    deferred &&
    ownerKey !== null &&
    !ownerInRoster &&
    reads.some((read) => read.bot.hostId === walkOwner?.hostId && read.state === 'failed')
  const sawFailedHostRead = useRef(false)
  useEffect(() => {
    if (deferred && sawFailedHostRead.current && !failedHostRead) {
      retryColdRestore()
    }
    sawFailedHostRead.current = failedHostRead
  }, [deferred, failedHostRead, retryColdRestore])
  // A live host can still have an offline member report until its reader catches up.
  useColdRestoreReconnect(offlineRow ? null : (walkOwner?.hostId ?? null), walk)
  return { owner, listed, openBot }
}
