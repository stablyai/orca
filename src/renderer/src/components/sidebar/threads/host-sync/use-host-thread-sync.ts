import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { useThreadHistory } from '../thread-history'
import type { DirectHosts, SavedThread } from '../thread-record'
import { hostMissesSnooze, noteHostSnooze } from '../snooze/thread-notification-sync'
import {
  followHostThreads,
  readHostThreads,
  reportThread,
  stopHostThreads,
  subscribeHostThreads,
  threadKeeper
} from './host-threads'
import { hasSameSnooze, hostIdentity, reportToHost, takeHostThread } from './reconcile-host-thread'

type History = ReturnType<typeof useThreadHistory>

/**
 * Keeps this window's history and the hosts that run its threads in step, for phones and other computers: takes in
 * what was chosen there, and tells a host what it lacks. Never adds a thread this window does not know.
 */
export function useHostThreadSync(
  profile: string | null,
  history: History,
  settled: boolean,
  directHosts?: DirectHosts
): void {
  const byHost = useSyncExternalStore(subscribeHostThreads, readHostThreads)
  const { openRecords, savedRows, savedRecord, closed, saving, replacing, applyShared } = history
  const active = settled && history.ready && !!profile && !isWebClientLocation()
  /** Threads deleted in this window's history, and when each was seen open again since: on purpose. */
  const deleted = useRef(new Map<string, number | undefined>())
  const heldSnoozes = useRef(new Map<string, number>())

  useEffect(() => {
    if (!active) {
      return undefined
    }
    deleted.current.clear()
    heldSnoozes.current.clear()
    return stopHostThreads
  }, [active, profile])

  const reconcile = useEffectEvent((rows: Iterable<SavedThread>, isOpen: boolean) => {
    const now = Date.now()
    const taken: SavedThread[] = []
    for (const row of rows) {
      const identity = hostIdentity(row)
      const keeper = identity && keeperOf(row.host, directHosts)
      if (!keeper) {
        continue
      }
      followHostThreads(keeper)
      if (saving.has(row.key) || replacing.has(row.key)) {
        continue
      }
      const id = JSON.stringify([keeper, identity.key])
      if (row.deleted) {
        deleted.current.set(id, undefined)
      } else if (isOpen && deleted.current.has(id)) {
        deleted.current.set(id, deleted.current.get(id) ?? now)
      }
      const host = byHost.get(keeper)
      if (!host) {
        continue
      }
      const { behind } = host
      const answer = host.threads.get(identity.key)
      const known =
        answer?.snooze && hostMissesSnooze(profile, row, host.askedAt, directHosts)
          ? { ...answer, snooze: undefined }
          : answer
      if (known?.snooze && 'until' in known.snooze && hasSameSnooze(row, known.snooze, behind)) {
        heldSnoozes.current.set(id, known.snooze.setAt)
      }
      const context = {
        isOpen,
        now,
        heldSnooze: heldSnoozes.current.get(id),
        reopenedAt: deleted.current.get(id)
      }
      const next = takeHostThread(row, known, behind, context)
      if (next) {
        noteHostSnooze(row, next, directHosts)
        taken.push(next)
        continue
      }
      reportThread(keeper, identity.key, row.key, reportToHost(row, known, host, context))
    }
    applyShared(taken)
  })

  const { records } = closed
  const reconcileClosed = useEffectEvent(() => {
    reconcile(records.values(), false)
    // The mark of a deleted thread outlives its return until the history is next merged.
    const open = new Set([...openRecords.values()].map((row) => hostIdentity(row)?.key))
    const isGone = (row: SavedThread) =>
      row.deleted && savedRecord(row.key)?.deleted && !open.has(hostIdentity(row)?.key)
    reconcile([...savedRows.values()].filter(isGone), false)
  })

  useEffect(() => {
    if (active) {
      reconcile(openRecords.values(), true)
    }
  }, [active, openRecords, byHost, saving, replacing, directHosts])

  useEffect(() => {
    if (active) {
      reconcileClosed()
    }
  }, [active, records, savedRows, byHost, saving, replacing, directHosts])
}

const keeperOf = (host: ExecutionHostId, directHosts: DirectHosts | undefined) =>
  threadKeeper(directHosts?.get(host) ?? host)
