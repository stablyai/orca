import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { isWslHostRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { UI_STATUS_BAR_ITEM_UPDATE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/orcad-runtime-capabilities'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { setStatusBarItemEnabled } from '../../../../shared/status-bar/status-bar-item-selection'
import { isRuntimeEnvironmentManuallyDisconnected } from '../connectivity/runtime-environment-manual-disconnect'

const SYNC_TIMEOUT_MS = 5_000
const RESTORED_MARKER = '_antigravityStatusBarDefaultRestored'
const syncByEnvironment = new Map<string, Promise<void>>()
const syncByConnection = new WeakMap<RemoteRuntimeSharedControlConnection, () => void>()
let preferenceSync = newPreferenceSyncState()

type RemoteUsageUI = Pick<PersistedUIState, 'statusBarItems' | typeof RESTORED_MARKER>
type UsageHostStatus = Pick<
  RuntimeStatus,
  'capabilities' | 'desktopWindowStatus' | 'remoteUpdateSupport'
>
type ControlRequest = <T>(method: string, params?: unknown) => Promise<RuntimeRpcResponse<T>>

function newPreferenceSyncState() {
  return {
    enabled: false,
    preferenceChangeVersion: 0,
    lastSyncedVersionByEnvironment: new Map<string, number>()
  }
}

export function initializeRemoteAntigravityUsageSync(): void {
  preferenceSync = newPreferenceSyncState()
}

export function syncRemoteAntigravityUsageForConnections(
  enabled: boolean,
  connections: Iterable<{ connection: RemoteRuntimeSharedControlConnection }>
): void {
  preferenceSync.enabled = enabled
  preferenceSync.preferenceChangeVersion += 1
  for (const { connection } of connections) {
    if (connection.isReady()) {
      syncByConnection.get(connection)?.()
    }
  }
}

export function syncRemoteAntigravityUsageOnReady(
  environmentId: string,
  connection: RemoteRuntimeSharedControlConnection
): void {
  const sync = createRemoteAntigravityUsageSync(environmentId, connection)
  syncByConnection.set(connection, sync)
  sync()
}

function isHeadlessUsageHost(status: UsageHostStatus): boolean {
  if (status.desktopWindowStatus === 'available') {
    return false
  }
  const installMode = status.remoteUpdateSupport?.installMode
  return (
    status.desktopWindowStatus === 'blocked' ||
    installMode === 'supervised-headless-serve' ||
    installMode === 'unsupported-headless-serve'
  )
}

function createRemoteAntigravityUsageSync(
  environmentId: string,
  connection: RemoteRuntimeSharedControlConnection
): () => void {
  const generation = connection.socketGeneration.peek()
  let hostStatus: UsageHostStatus | undefined
  const syncOlderHost = createOlderHostSync()
  const isCurrent = (): boolean =>
    connection.isReady() &&
    connection.socketGeneration.peek() === generation &&
    !isRuntimeEnvironmentManuallyDisconnected(environmentId)

  return () => {
    const state = preferenceSync
    const { enabled, preferenceChangeVersion: version, lastSyncedVersionByEnvironment } = state
    const isPending = (): boolean =>
      state === preferenceSync && version > (lastSyncedVersionByEnvironment.get(environmentId) ?? 0)
    if (!isPending()) {
      return
    }
    const beforeSend = (): void => {
      if (!isCurrent() || state !== preferenceSync) {
        throw new Error('Antigravity usage sync connection changed')
      }
    }
    const request: ControlRequest = (method, params) => {
      beforeSend()
      return connection.request(method, params, SYNC_TIMEOUT_MS, undefined, undefined, {
        beforeSend
      })
    }

    void runKeyedSerializedOperation(syncByEnvironment, environmentId, async () => {
      if (!isPending() || !isCurrent()) {
        return
      }
      const environment = await resolveEnvironment(
        getAppEnvironment().getPath('userData'),
        environmentId
      )
      if (environment.id !== environmentId || isWslHostRuntimeEnvironment(environment)) {
        return
      }

      let status = hostStatus
      if (!status) {
        const reply = await request<UsageHostStatus>('status.get', {})
        if (!reply.ok) {
          return
        }
        status = reply.result
        // Node orcad hosts cannot open a window; keep non-blocked --serve hosts fresh across toggles.
        if (status.desktopWindowStatus === 'blocked') {
          hostStatus = status
        }
      }
      if (!isHeadlessUsageHost(status)) {
        return
      }

      const synced = status.capabilities?.includes(UI_STATUS_BAR_ITEM_UPDATE_RUNTIME_CAPABILITY)
        ? (await request('ui.setStatusBarItem', { item: 'antigravity', enabled })).ok
        : await syncOlderHost(request, enabled)
      if (synced) {
        lastSyncedVersionByEnvironment.set(environmentId, version)
      }
    }).catch(() => {
      // An interrupted toggle remains pending for the next ready socket.
    })
  }
}

function createOlderHostSync(): (request: ControlRequest, enabled: boolean) => Promise<boolean> {
  let isLegacy: boolean | undefined
  return async (request, enabled) => {
    const reply = await request<{ ui: RemoteUsageUI }>('ui.get')
    if (!reply.ok || !Array.isArray(reply.result.ui?.statusBarItems)) {
      return false
    }
    const { statusBarItems } = reply.result.ui
    const updated = setStatusBarItemEnabled(statusBarItems, 'antigravity', enabled)
    if (updated !== statusBarItems && !(await request('ui.set', { statusBarItems: updated })).ok) {
      return false
    }

    if (reply.result.ui[RESTORED_MARKER] === true) {
      isLegacy = false
    }
    if (isLegacy === undefined) {
      // Fresh profiles can lack the marker. Modern schemas drop its null value without changing UI state.
      const probe = await request('ui.set', { [RESTORED_MARKER]: null })
      if (probe.ok) {
        isLegacy = false
      } else if (
        probe.error.code === 'invalid_argument' &&
        probe.error.message.includes(RESTORED_MARKER)
      ) {
        isLegacy = true
      } else {
        return false
      }
    }
    return !isLegacy || (await request('settings.update', { antigravityUsageEnabled: enabled })).ok
  }
}
