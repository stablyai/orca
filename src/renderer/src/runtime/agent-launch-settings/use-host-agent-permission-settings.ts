import { useCallback, useSyncExternalStore } from 'react'
import type { AgentPermissionSettings } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  readHostAgentLaunchSettings,
  subscribeHostAgentLaunchSettings,
  type AgentLaunchSettingsOwner
} from './agent-launch-settings-transport'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

/** One host's answer, shared by every view of it while any is open; the latest read wins. */
type HostPermission = {
  value: AgentPermissionSettings | null
  read: number
  /** Cancels the read in flight when a newer one starts or the last view closes. */
  abort: AbortController | null
  listeners: Set<() => void>
  stop: () => void
}

const hosts = new Map<string, HostPermission>()

function read(key: string, owner: AgentLaunchSettingsOwner, host: HostPermission): void {
  const current = ++host.read
  host.abort?.abort()
  const abort = new AbortController()
  host.abort = abort
  const settle = (value: AgentPermissionSettings | null): void => {
    if (host.read === current && hosts.get(key) === host) {
      host.value = value
      host.listeners.forEach((listener) => listener())
    }
  }
  readHostAgentLaunchSettings(owner, abort.signal).then(
    (settings) => {
      const permission = settings?.agentPermission
      settle(
        permission
          ? {
              agentPermissionDefault: permission.default,
              agentPermissionOverrides: permission.overrides,
              ...(permission.projects ? { agentPermissionProjects: permission.projects } : {}),
              ...(permission.folders ? { agentPermissionFolders: permission.folders } : {})
            }
          : null
      )
    },
    () => settle(null)
  )
}

function subscribeHost(
  key: string,
  owner: AgentLaunchSettingsOwner,
  listener: () => void
): () => void {
  let host = hosts.get(key)
  if (!host) {
    const created: HostPermission = {
      value: null,
      read: 0,
      abort: null,
      listeners: new Set(),
      stop: () => {}
    }
    const refresh = (): void => read(key, owner, created)
    const unsubscribe = subscribeHostAgentLaunchSettings((changed) => {
      if (
        changed.environmentId === owner.environmentId &&
        changed.pairingRevision === owner.pairingRevision
      ) {
        refresh()
      }
    })
    const disconnect = subscribeRuntimeHostContactRegained(owner.environmentId, refresh)
    created.stop = () => {
      unsubscribe()
      disconnect()
      created.abort?.abort()
    }
    hosts.set(key, created)
    host = created
    refresh()
  }
  const entry = host
  entry.listeners.add(listener)
  return () => {
    entry.listeners.delete(listener)
    // Closed everywhere: a later view reads the host again rather than show this answer.
    if (entry.listeners.size === 0 && hosts.get(key) === entry) {
      entry.stop()
      hosts.delete(key)
    }
  }
}

/** A paired host's own Agent Permissions, re-read when they change or contact returns; null until
 *  it answers, when it can't, or with no host. */
export function useHostAgentPermissionSettings(
  environmentId: string | null
): AgentPermissionSettings | null {
  const environment = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    environmentId ? runtimeEnvironmentById(runtimeEnvironments, environmentId) : undefined
  )
  const pairingRevision = environment?.pairingRevision ?? environment?.createdAt
  const runtimeId = environment?.runtimeId ?? undefined
  const key = JSON.stringify([environmentId, pairingRevision, runtimeId])
  const subscribe = useCallback(
    (listener: () => void) =>
      environmentId
        ? subscribeHost(key, { environmentId, pairingRevision, runtimeId }, listener)
        : subscribeToNothing(),
    [environmentId, key, pairingRevision, runtimeId]
  )
  return useSyncExternalStore(subscribe, () =>
    environmentId ? (hosts.get(key)?.value ?? null) : null
  )
}
