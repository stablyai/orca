import { useCallback, useRef } from 'react'
import { useFocusEffect } from 'expo-router'
import { useAppActive } from '../../../hooks/use-now'
import type { MobileRelayHost } from '../../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import { REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import {
  forgetManagedServerUpdates,
  readManagedServerUpdate,
  settleManagedServerUpdate
} from './host-managed-server-update'
import { forgetHostOrcaUpdates, readHostOrcaUpdate, settleHostOrcaUpdate } from './host-orca-update'
import { hostOrcaUpdateKey, hostOrcaUpdateKeyOwnedBy } from './host-orca-update-transport'

/** The computer forwards a server's `updater.*` to it: one too old to would refuse them. */
export const relaysServerUpdates = (
  client: RpcClient,
  hostCapabilities: readonly string[]
): boolean =>
  relaysToServers(client, hostCapabilities) &&
  hostCapabilities.includes(REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY)

export const environmentIdOf = (host: MobileRelayHost): string =>
  host.hostId.slice('runtime:'.length)

// A read that didn't answer (a timeout while the computer stays connected) is asked again, at most
// three times per server per visit, while the screen stays open; nothing else would ask it, as the
// server list keeps its identity while unchanged.
const READ_RETRY_MS = 15_000
const READ_RETRIES = 3

/**
 * Reads each listed server's update once per visit, retrying only ones that didn't answer, and drops
 * what the store kept for servers the computer no longer lists.
 */
export function useReadServerUpdates(
  hostId: string,
  client: RpcClient | null,
  hostCapabilities: readonly string[],
  hosts: readonly MobileRelayHost[] | null,
  online: boolean
): void {
  // Keys that answered this visit; a new set per visit, so a late reply never marks the next one.
  const answered = useRef(new Set<string>())
  // Reads still on their way, across visits too: a key is never asked twice at once.
  const pending = useRef(new Set<string>())
  const listedKeys = useRef<readonly string[]>([])
  // Unanswered reads per key this visit, and the live effect run's way to ask them again.
  const failures = useRef(new Map<string, number>())
  const retry = useRef<(() => void) | null>(null)
  // Backgrounding keeps the screen focused, so the app's own state stops the reads and their timer.
  const appActive = useAppActive()
  useFocusEffect(
    useCallback(() => {
      if (!client || !online || !hosts || !appActive) {
        return
      }
      listedKeys.current = hosts.map((host) => hostOrcaUpdateKey(hostId, host.hostId))
      const listed = new Set(listedKeys.current)
      const gone = (key: string) =>
        hostOrcaUpdateKeyOwnedBy(key, hostId) && key !== hostId && !listed.has(key)
      forgetHostOrcaUpdates(gone)
      forgetManagedServerUpdates(gone)
      const canManage = hostCapabilities.includes(MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY)
      const relays = relaysServerUpdates(client, hostCapabilities)
      const visitAnswered = answered.current
      const exhausted = (key: string) => (failures.current.get(key) ?? 0) > READ_RETRIES
      const askUnanswered = () => {
        for (const host of hosts) {
          const key = hostOrcaUpdateKey(hostId, host.hostId)
          if (visitAnswered.has(key) || pending.current.has(key) || exhausted(key)) {
            continue
          }
          const ask = (read: Promise<boolean>) => {
            pending.current.add(key)
            void read.then((ok) => {
              pending.current.delete(key)
              if (ok) {
                visitAnswered.add(key)
                return
              }
              failures.current.set(key, (failures.current.get(key) ?? 0) + 1)
              // Whichever run is live asks again, so a list change while the read was out loses nothing.
              retry.current?.()
            })
          }
          // Only a server the computer is connected to: a read must never make it dial SSH.
          if (host.managedOverSsh && canManage && host.health === 'available') {
            ask(readManagedServerUpdate(client, key, environmentIdOf(host)))
          } else if (!host.managedOverSsh && relays && host.relay === 'ready') {
            ask(readHostOrcaUpdate(scopeRpcClientToExecutionHost(client, host.hostId), key))
          }
        }
      }
      // One timer per run, cleared with it; the run after a new list or a return asks what's left.
      let retryTimer: ReturnType<typeof setTimeout> | null = null
      retry.current = () => {
        retryTimer ??= setTimeout(() => {
          retryTimer = null
          askUnanswered()
        }, READ_RETRY_MS)
      }
      askUnanswered()
      return () => {
        retry.current = null
        if (retryTimer) {
          clearTimeout(retryTimer)
        }
      }
    }, [appActive, client, hostCapabilities, hostId, hosts, online])
  )
  // Leaving the screen lets the next visit read again, and closes finished results (one whose sheet
  // was hidden mid-restart included); an update still going keeps its row.
  useFocusEffect(
    useCallback(
      () => () => {
        for (const key of listedKeys.current) {
          settleManagedServerUpdate(key)
          settleHostOrcaUpdate(key)
        }
        answered.current = new Set()
        failures.current = new Map()
      },
      []
    )
  )
}
