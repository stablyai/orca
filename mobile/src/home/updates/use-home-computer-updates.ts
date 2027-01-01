import { useEffect, useRef } from 'react'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import {
  checkHostOrcaUpdate,
  discardHostOrcaUpdate,
  readHostOrcaUpdate,
  settleHostOrcaUpdate,
  type HostOrcaUpdate
} from '../../host-screen/identity/updates/host-orca-update'
import { hostOrcaUpdateRowValue } from '../../host-screen/identity/updates/host-orca-update-row-value'
import { offeredOrcaVersion } from '../../host-screen/identity/updates/host-orca-update-snapshot'
import {
  useDueHostOrcaUpdateKeys,
  useHostOrcaUpdate,
  useHostOrcaUpdateWaiting
} from '../../host-screen/identity/updates/use-host-orca-update'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../transport/connection/client-context'
import type { ConnectionState } from '../../transport/connection/connection-state'
import { useAppInForeground } from '../use-app-in-foreground'
import type { HomeComputerUpdate } from './HomeComputerUpdateButton'

const READ_EVERY_MS = 30 * 60_000
const DONE_SHOWN_MS = 4_000

/** It failed here, but the computer has reached that version since. */
const hasPassedFailure = ({ entry, snapshot }: HostOrcaUpdate): boolean =>
  entry?.phase === 'failed' &&
  entry.targetVersion !== null &&
  hasReachedAppVersion(snapshot?.appVersion ?? '', entry.targetVersion)

/** The computer offers an update the phone can install, or this phone is running one. */
export function hasHomeComputerUpdate(update: HostOrcaUpdate): boolean {
  const { entry, snapshot } = update
  if (entry) {
    return entry.phase !== 'current' && !hasPassedFailure(update)
  }
  const offered = offeredOrcaVersion(snapshot)
  return (
    offered !== null && offered !== snapshot?.appVersion && snapshot?.support.automatic === true
  )
}

/** Offered and not started: what Update all runs. */
const isUnstarted = (update: HostOrcaUpdate): boolean =>
  !update.entry && hasHomeComputerUpdate(update)

/** Asks each connected computer once per connection, and now and then while Home stays open. */
export function useReadHomeComputerUpdates(
  hostStates: Readonly<Record<string, ConnectionState>>,
  shown: boolean
): void {
  const connections = useRpcClientContext()
  const active = useAppInForeground(shown)
  const readAt = useRef(new Map<string, number>())
  const connected = Object.keys(hostStates)
    .filter((id) => hostStates[id] === 'connected')
    .sort()
    .join('\n')
  useEffect(() => {
    const ids = connected.split('\n').filter(Boolean)
    for (const id of readAt.current.keys()) {
      if (!ids.includes(id)) {
        readAt.current.delete(id)
      }
    }
    if (!active) {
      return
    }
    const readDue = (): void => {
      for (const { hostId, client } of connections.getAllClients()) {
        const last = readAt.current.get(hostId)
        if (!ids.includes(hostId) || (last !== undefined && Date.now() - last < READ_EVERY_MS)) {
          continue
        }
        readAt.current.set(hostId, Date.now())
        void readHostOrcaUpdate(client, hostId).then((answered) => {
          if (answered) {
            return checkHostOrcaUpdate(connections, hostId)
          }
          // Asked again on the next connection or return to the app, not in half an hour.
          readAt.current.delete(hostId)
          return undefined
        })
      }
    }
    readDue()
    const timer = setInterval(readDue, READ_EVERY_MS)
    return () => clearInterval(timer)
  }, [connected, active, connections])
}

export function useUnstartedHomeUpdates(hostIds: readonly string[]): string[] {
  return useDueHostOrcaUpdateKeys(hostIds, isUnstarted).split('\n').filter(Boolean)
}

/** One computer's update for its row; undefined when there is nothing to show. */
export function useHomeComputerUpdate(
  hostId: string,
  online: boolean,
  sheetOpen: boolean,
  onOpen: () => void
): HomeComputerUpdate | undefined {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const update = useHostOrcaUpdate(hostId)
  const waiting = useHostOrcaUpdateWaiting(hostId)
  const { entry } = update
  const done = entry?.phase === 'updated'
  const settles = done || entry?.phase === 'current'
  useEffect(() => {
    if (!settles || sheetOpen) {
      return
    }
    const timer = setTimeout(() => settleHostOrcaUpdate(hostId), DONE_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [settles, sheetOpen, hostId])
  const passed = hasPassedFailure(update)
  useEffect(() => {
    if (passed && !sheetOpen) {
      discardHostOrcaUpdate(hostId)
    }
  }, [passed, sheetOpen, hostId])
  // An offer can't start while its computer is out of reach, and the row has that to say.
  if (!hasHomeComputerUpdate(update) || (!entry && !online)) {
    return undefined
  }
  const words = done
    ? { value: t('host.updates.updated', 'Updated'), valueColor: colors.textSecondary }
    : hostOrcaUpdateRowValue(update, t, colors, waiting)
  const running = (update.busy || entry?.phase === 'restarting') && !waiting && !done
  return {
    value: words.value,
    color: words.valueColor,
    offered: !running && !waiting && (!entry || entry.phase === 'downloaded'),
    running,
    done,
    away: entry?.phase === 'restarting',
    onPress: onOpen
  }
}
