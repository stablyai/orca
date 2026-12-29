import { useEffect, useState } from 'react'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import {
  WSL_PROJECTS_DEGRADATION_CAPABILITY,
  WSL_PROJECTS_NEED_APP_CODE,
  WSL_PROJECTS_NEED_APP_MESSAGES
} from '#shared/remote-runtime/protocol/runtime-capability-degradation'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useAppStore } from '@/store/index'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { SettingsSection } from '../../section-layout/SettingsSection'
import { RuntimeServersPageProvider } from '../runtime-servers-page-context'
import { RemoteServerUpdateDialog } from '../updates/RemoteServerUpdateDialog'
import { RuntimeEnvironmentsPane } from './RuntimeEnvironmentsPane'

// Stateful harness for interaction checks: the real pane, its dialogs and the update dialog,
// with window.api stubbed and every call recorded on window.__runtimeServersLog.

let runtimeServersLog: string[] = []

function log(entry: string): void {
  runtimeServersLog = [...runtimeServersLog, entry]
  Reflect.set(window, '__runtimeServersLog', runtimeServersLog)
}

function environment(id: string, address: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: id,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [{ id: `${id}-ws`, kind: 'websocket', label: 'WebSocket', endpoint: address }],
    preferredEndpointId: `${id}-ws`
  }
}

const servers: PublicKnownRuntimeEnvironment[] = [
  { ...environment('dev-box', 'ws://192.0.2.12:6768'), connectionDependency: 'ssh-tunnel' },
  environment('gpu-runner', 'ws://192.0.2.13:6768'),
  environment('home-desktop', 'ws://192.0.2.14:6768')
]
const wslHost: PublicKnownRuntimeEnvironment = {
  ...environment('ubuntu-wsl', 'ws://192.0.2.16:6768'),
  name: 'Ubuntu (WSL)',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 6768, remotePort: 6768 }
}

const windowsServers = [
  environment('office-pc', 'ws://192.0.2.18:6768'),
  environment('studio-pc', 'ws://192.0.2.19:6768')
]

function wslNotice(selector: string): Pick<RuntimeStatus, 'degradations' | 'hostPlatform'> {
  const reason = selector === 'studio-pc' ? 'moved' : 'in_distro'
  return {
    hostPlatform: 'win32',
    degradations: [
      {
        code: WSL_PROJECTS_NEED_APP_CODE,
        capability: WSL_PROJECTS_DEGRADATION_CAPABILITY,
        message: WSL_PROJECTS_NEED_APP_MESSAGES[reason],
        reason
      }
    ]
  }
}

const oldManualServer = environment('build-box', 'ws://192.0.2.17:6768')

function update(
  server: PublicKnownRuntimeEnvironment,
  phase: RemoteServerUpdateEntry['phase']
): RemoteServerUpdateEntry {
  if (server.id === oldManualServer.id) {
    return {
      environmentId: server.id,
      name: server.name,
      phase: 'manual',
      currentVersion: '1.8.0',
      targetVersion: null,
      progress: null,
      runtimeId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      isLinuxOrcad: true,
      support: {
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'updater-unavailable'
      },
      error: null
    }
  }
  return {
    environmentId: server.id,
    name: server.name,
    phase,
    currentVersion: '1.8.0',
    targetVersion: server.id === 'no-target' ? null : '1.9.0',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: phase === 'failed' ? 'The server did not restart.' : null
  }
}

function okStatus(selector: string): RuntimeRpcResponse<RuntimeStatus> {
  return {
    id: 'fixture',
    _meta: { runtimeId: selector },
    ok: true,
    result: {
      runtimeId: selector,
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0,
      appVersion: '1.8.0',
      machineName: selector,
      hostPlatform: 'linux',
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION,
      ...(windowsServers.some(({ id }) => id === selector) ? wslNotice(selector) : {})
    }
  }
}

function revokedStatus(environmentId: string): RuntimeEnvironmentStatus {
  return {
    status: null,
    checkedAt: 1,
    snapshot: {
      environmentId,
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: null,
      verification: 'blocked',
      blockedReason: 'access-revoked',
      transport: 'ready'
    }
  }
}

function installApi(
  saved: PublicKnownRuntimeEnvironment[],
  unreachable: Set<string>,
  listSettles: boolean,
  web: boolean
): () => void {
  const previousWeb = Object.getOwnPropertyDescriptor(window, '__ORCA_WEB_CLIENT__')
  const previousApi = window.api
  runtimeServersLog = []
  Reflect.set(window, '__runtimeServersLog', runtimeServersLog)
  Reflect.set(window, '__ORCA_WEB_CLIENT__', web)
  const baseManagedOrcad = previousApi.runtimeEnvironments.managedOrcad
  const runtimeEnvironments: typeof window.api.runtimeEnvironments = {
    ...previousApi.runtimeEnvironments,
    list: () => (listSettles ? Promise.resolve(saved) : new Promise<never>(() => {})),
    getStatus: async ({ selector }) => {
      if (unreachable.has(selector)) {
        throw new Error('connect ECONNREFUSED')
      }
      return okStatus(selector)
    },
    connect: async ({ selector }) => {
      log(`connect:${selector}`)
      unreachable.delete(selector)
      return okStatus(selector)
    },
    managedOrcad: baseManagedOrcad
      ? { ...baseManagedOrcad, listPendingMigrations: async () => [] }
      : undefined
  }
  const mobile: typeof window.api.mobile = {
    ...previousApi.mobile,
    onDevicesChanged: () => () => {},
    listRuntimeAccessGrants: async () => ({ grants: [] })
  }
  // The fixture bridge wraps every object read. The managed catalog depends on a stable API object.
  const nextApi: typeof window.api = Object.create(previousApi)
  window.api = Object.assign(nextApi, { runtimeEnvironments, mobile })
  return () => {
    window.api = previousApi
    if (previousWeb) {
      Object.defineProperty(window, '__ORCA_WEB_CLIENT__', previousWeb)
    } else {
      Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
    }
  }
}

function Harness({
  initialActiveId,
  restoreApi,
  web
}: {
  initialActiveId: string | null
  restoreApi: () => void
  web: boolean
}): React.JSX.Element {
  const [activeId, setActiveId] = useState<string | null>(initialActiveId)
  useEffect(() => restoreApi, [restoreApi])
  const settings: GlobalSettings = {
    ...getDefaultSettings('/tmp'),
    machineName: 'work-laptop',
    activeRuntimeEnvironmentId: activeId
  }
  return (
    <RuntimeServersPageProvider>
      <SettingsSection
        id="servers"
        forceVisible
        title="Remote Orca servers"
        description={web ? 'Connect to a saved Orca server.' : 'Work on another machine from here.'}
        fullWidthDescriptionOnNarrow
      >
        <RuntimeEnvironmentsPane
          settings={settings}
          canGeneratePairingUrl={!web}
          allowLocalRuntime={!web}
          setActiveRuntimeEnvironmentPreference={async (environmentId) => {
            log(`default:${environmentId ?? 'this-computer'}`)
            // Held briefly so interaction checks can observe the busy state.
            await new Promise((resolve) => setTimeout(resolve, 800))
            setActiveId(environmentId)
            return true
          }}
        />
      </SettingsSection>
      <RemoteServerUpdateDialog />
    </RuntimeServersPageProvider>
  )
}

function paneFixture({
  width = 720,
  web = false,
  activeId = 'dev-box',
  hydrated = true,
  saved = servers
}: {
  width?: number
  web?: boolean
  activeId?: string | null
  hydrated?: boolean
  saved?: PublicKnownRuntimeEnvironment[]
}): ReturnType<typeof defineFixture> {
  let restoreApi = (): void => {}
  return defineFixture({
    width,
    store: {
      runtimeEnvironments: hydrated ? saved : [],
      runtimeEnvironmentCatalogHydrated: hydrated,
      runtimeStatusByEnvironmentId: new Map([['home-desktop', revokedStatus('home-desktop')]]),
      remoteServerUpdates: new Map(
        saved.map((server) => [
          server.id,
          update(
            server,
            server.id === 'gpu-runner'
              ? 'failed'
              : server.id === 'dev-box' || server.id === 'no-target'
                ? 'available'
                : 'current'
          )
        ])
      ),
      refreshRemoteServerUpdates: async () => {},
      fetchRuntimeEnvironmentRepos: async () => [],
      fetchWorktreeLineage: async () => {},
      startRemoteServerUpdates: async (environmentIds) => {
        log(`update:${environmentIds?.join(',')}`)
        useAppStore.setState({ remoteServerUpdatesRunning: true })
        await new Promise((resolve) => setTimeout(resolve, 800))
        useAppStore.setState({ remoteServerUpdatesRunning: false })
      },
      readRuntimeHostStatusSnapshots: async () => {},
      settings: { ...getDefaultSettings('/tmp'), machineName: 'work-laptop' }
    },
    setup: () => {
      restoreApi = installApi(saved, new Set(['gpu-runner']), hydrated, web)
    },
    render: () => <Harness initialActiveId={activeId} restoreApi={restoreApi} web={web} />
  })
}

export const desktop = paneFixture({})
export const desktopNarrow = paneFixture({ width: 280 })
export const desktopMinimum = paneFixture({ width: 276 })
export const web = paneFixture({ web: true })
export const webNarrow = paneFixture({ web: true, width: 280 })
export const unlistedDefault = paneFixture({
  activeId: wslHost.id,
  saved: [...servers, wslHost]
})
export const missingDefault = paneFixture({ activeId: 'retired-server' })
/** An older server that must be updated once by hand before remote updates work. */
export const oldServerManualUpdate = paneFixture({ saved: [...servers, oldManualServer] })
export const oldServerManualUpdateFocus = {
  ...oldServerManualUpdate,
  interact: async (frame: HTMLElement) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    frame.querySelector<HTMLButtonElement>('button[aria-label="About manual update"]')?.focus()
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
}
/** Windows computers running `orca serve` on a profile with WSL projects. */
export const wslProjectsNeedApp = paneFixture({ activeId: null, saved: windowsServers })
export const wslProjectsNeedAppNarrow = paneFixture({
  activeId: null,
  saved: windowsServers,
  width: 280
})
export const wslProjectsNeedAppDetails = {
  ...wslProjectsNeedApp,
  interact: async (frame: HTMLElement) => {
    await new Promise((resolve) => setTimeout(resolve, 300))
    for (const button of frame.querySelectorAll<HTMLButtonElement>(
      'button[aria-expanded="false"]'
    )) {
      if (button.textContent === 'Details') {
        button.click()
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
}
export const beforeHydration = paneFixture({ hydrated: false })
export const minimumNoTargetVersion = paneFixture({
  width: 276,
  activeId: 'no-target',
  saved: [
    {
      ...environment('no-target', 'ws://192.0.2.17:6768'),
      connectionDependency: 'ssh-tunnel'
    }
  ]
})
