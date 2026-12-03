import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Store } from '../../../persistence/loading-store/store'
import { getDefaultUIState } from '../../../../shared/orca-profiles/constants'
import type { PersistedUIState } from '../../../../shared/orca-profiles/persisted-ui-state-types'
import type { StatusBarItem } from '../../../../shared/ui-chrome/ui-chrome-types'
import type { RemoteRuntimeSharedControlConnectionOptions } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-types'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RuntimeDesktopWindowStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RemoteServerUpdateInstallMode } from '../../../../shared/remote-runtime/host-catalog/remote-server-update'
import { UiUpdate } from '../../../../shared/rpc-contract/client-ui/client-ui-params'
import { registerRuntimeEnvironmentHandlers } from '../runtime-environments'
import {
  closeRemoteRuntimeSharedControlConnection,
  ensureRemoteRuntimeSharedControlConnection
} from './runtime-environment-request-connections'

const { resolveEnvironment, request, sockets } = vi.hoisted(() => ({
  resolveEnvironment: vi.fn(),
  request: vi.fn(),
  sockets: new Map<string, { ready: () => void; disconnect: () => void }>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/unused' },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn(), removeAllListeners: vi.fn() }
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments: async () => [],
  resolveEnvironment
}))
vi.mock(
  '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection',
  () => ({
    RemoteRuntimeSharedControlConnection: class {
      private ready = false
      readonly socketGeneration = { peek: () => this.generation }
      private generation = 0

      constructor(
        _connection: PairedRuntimeConnection,
        options: RemoteRuntimeSharedControlConnectionOptions
      ) {
        if (!options.environmentId) {
          throw new Error('Expected a saved runtime environment')
        }
        sockets.set(options.environmentId, {
          ready: () => {
            this.generation += 1
            this.ready = true
            void options.onReady?.()
          },
          disconnect: () => this.close()
        })
      }

      close(): void {
        this.ready = false
      }

      isReady(): boolean {
        return this.ready
      }

      request(method: string, params: unknown): unknown {
        if (!this.ready) {
          throw new Error('Disconnected')
        }
        return request(method, params)
      }
    }
  })
)
vi.mock('../catalog/runtime-environment-preference', () => ({
  watchRuntimeEnvironmentPreference: () => () => {}
}))
vi.mock('../catalog/runtime-environment-saved-ids', () => ({
  readSavedRuntimeEnvironmentIds: async () => new Set()
}))
vi.mock('../port-forwarding/runtime-environment-port-forward-handlers', () => ({
  forgetPortForwardsOfRemovedEnvironments: async () => {},
  registerRuntimeEnvironmentPortForwardHandlers: () => {}
}))
vi.mock('../../ssh/ssh-host-user-disconnect', () => ({
  holdLaunchReconnectOptOuts: async () => {}
}))
vi.mock('../../../wsl/host-lifecycle/wsl-host-client-declaration', () => ({
  declareWslHostClient: async () => {}
}))
vi.mock('./paired-desktop-account-declaration', () => ({ declarePairedDesktopAccount: () => {} }))

const pairing: PairedRuntimeConnection = {
  endpoint: 'ws://paired-host.invalid',
  hostPublicKeyB64: 'host-key',
  credential: { kind: 'token', deviceToken: 'token' }
}

function ok(result: unknown) {
  return { ok: true, result }
}

function makeHost({
  legacy = false,
  restoredMarker = !legacy,
  items = ['ports', 'codex'],
  windowStatus = 'blocked',
  installMode,
  atomic = false
}: {
  legacy?: boolean
  restoredMarker?: boolean
  items?: StatusBarItem[]
  windowStatus?: RuntimeDesktopWindowStatus
  installMode?: RemoteServerUpdateInstallMode
  atomic?: boolean
} = {}) {
  let statusBarItems = items
  let legacyEnabled = false
  const writes: StatusBarItem[][] = []
  const rpc = async (method: string, params: unknown) => {
    switch (method) {
      case 'status.get':
        expect(params).toEqual({})
        return ok({
          desktopWindowStatus: windowStatus,
          ...(installMode ? { remoteUpdateSupport: { installMode } } : {}),
          capabilities: atomic ? ['ui.status-bar-item-update.v1'] : []
        })
      case 'ui.get':
        return ok({
          ui: {
            statusBarItems,
            ...(restoredMarker ? { _antigravityStatusBarDefaultRestored: true } : {})
          }
        })
      case 'ui.set': {
        if (
          legacy &&
          params &&
          typeof params === 'object' &&
          '_antigravityStatusBarDefaultRestored' in params
        ) {
          return {
            ok: false,
            error: {
              code: 'invalid_argument',
              message: 'Unrecognized key: "_antigravityStatusBarDefaultRestored"'
            }
          }
        }
        const { statusBarItems: next } = UiUpdate.parse(params)
        if (next) {
          statusBarItems = next
          writes.push(next)
        }
        return ok({ ui: { statusBarItems } })
      }
      case 'ui.setStatusBarItem':
        if (atomic && params && typeof params === 'object' && 'enabled' in params) {
          statusBarItems = statusBarItems.filter((item) => item !== 'antigravity')
          if (params.enabled) {
            statusBarItems.push('antigravity')
          }
          writes.push(statusBarItems)
          return ok({})
        }
        break
      case 'settings.update':
        if (
          legacy &&
          params &&
          typeof params === 'object' &&
          'antigravityUsageEnabled' in params &&
          typeof params.antigravityUsageEnabled === 'boolean'
        ) {
          legacyEnabled = params.antigravityUsageEnabled
          return ok({})
        }
    }
    return { ok: false, error: { code: 'invalid_argument', message: method } }
  }
  request.mockImplementation(rpc)
  return {
    rpc,
    items: () => statusBarItems,
    replaceItems: (next: StatusBarItem[]) => {
      statusBarItems = next
    },
    legacyEnabled: () => legacyEnabled,
    writes
  }
}

function makeStore(statusBarItems: StatusBarItem[] = ['antigravity']) {
  let ui = { ...getDefaultUIState(), statusBarItems }
  const listeners = new Set<(state: PersistedUIState) => void>()
  const store = {
    getUI: () => ui,
    getWorkspaceSessionHostIds: () => [],
    onUIChanged: (listener: (state: PersistedUIState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this stub implements the Store methods used during handler registration and sync.
    store: store as unknown as Store,
    update: (patch: Partial<PersistedUIState>) => {
      ui = { ...ui, ...patch }
      for (const listener of listeners) {
        listener(ui)
      }
    }
  }
}

function connect(environmentId = 'remote') {
  ensureRemoteRuntimeSharedControlConnection(environmentId, pairing)
  const socket = sockets.get(environmentId)
  if (!socket) {
    throw new Error(`No shared connection for ${environmentId}`)
  }
  socket.ready()
  return socket
}

const wait = { timeout: 300, interval: 5 }
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))
const methods = () => request.mock.calls.map(([method]) => method)

describe('Antigravity usage preference on paired hosts', () => {
  beforeEach(() => {
    request.mockReset()
    resolveEnvironment.mockReset().mockImplementation(async (_path, id: string) => ({
      id,
      ...(id === 'wsl' ? { orcadDeployment: { kind: 'wsl' } } : {})
    }))
  })

  afterEach(() => {
    for (const id of sockets.keys()) {
      closeRemoteRuntimeSharedControlConnection(id)
    }
    sockets.clear()
  })

  it('leaves a headless host opted out on initial connection with an untouched preference', async () => {
    const host = makeHost()
    const local = makeStore()
    await registerRuntimeEnvironmentHandlers(local.store)
    connect()
    local.update({ statusBarItems: ['antigravity', 'grok'] })
    await nextTurn()
    expect(host.items()).toEqual(['ports', 'codex'])
    expect(methods()).toEqual([])
  })

  it.each([
    { windowStatus: 'available', installMode: 'interactive' },
    { windowStatus: 'openable', installMode: 'interactive' },
    { windowStatus: 'initializing', installMode: 'interactive' },
    { windowStatus: 'available', installMode: 'supervised-headless-serve' }
  ] as const)(
    'leaves a $installMode host with window status $windowStatus untouched after a toggle',
    async ({ windowStatus, installMode }) => {
      const host = makeHost({ windowStatus, installMode })
      const local = makeStore([])
      await registerRuntimeEnvironmentHandlers(local.store)
      connect()
      local.update({ statusBarItems: ['antigravity'] })
      await nextTurn()
      expect(host.items()).toEqual(['ports', 'codex'])
      expect(methods()).toEqual(['status.get'])
    }
  )

  it('stops syncing if a --serve host opens a desktop window between toggles', async () => {
    let windowStatus: RuntimeDesktopWindowStatus = 'initializing'
    const host = makeHost({
      windowStatus: 'initializing',
      installMode: 'supervised-headless-serve',
      atomic: true
    })
    request.mockImplementation(async (method, params) => {
      if (method === 'status.get') {
        return ok({
          desktopWindowStatus: windowStatus,
          remoteUpdateSupport: { installMode: 'supervised-headless-serve' },
          capabilities: ['ui.status-bar-item-update.v1']
        })
      }
      return host.rpc(method, params)
    })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    connect()
    local.update({ statusBarItems: ['antigravity'] })
    await vi.waitFor(() => expect(host.items()).toContain('antigravity'), wait)
    windowStatus = 'available'
    local.update({ statusBarItems: [] })
    await nextTurn()
    expect(host.items()).toEqual(['ports', 'codex', 'antigravity'])
    expect(methods()).toEqual(['status.get', 'ui.setStatusBarItem', 'status.get'])
  })

  it('queries only the non-WSL peer and merges only Antigravity on a connected toggle', async () => {
    const host = makeHost({
      windowStatus: 'blocked',
      installMode: 'supervised-headless-serve'
    })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    connect('wsl')
    connect()
    local.update({ statusBarItems: ['antigravity'] })
    await vi.waitFor(() => expect(host.items()).toEqual(['ports', 'codex', 'antigravity']), wait)
    local.update({ statusBarItems: ['antigravity', 'grok'] })
    local.update({ statusBarItems: ['grok'] })
    await vi.waitFor(() => expect(host.items()).toEqual(['ports', 'codex']), wait)
    expect(methods()).toEqual(['status.get', 'ui.get', 'ui.set', 'ui.get', 'ui.set'])
  })

  it('flushes an offline toggle once and preserves another desktop’s opt-out on later reconnects', async () => {
    const host = makeHost({ atomic: true })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    const socket = connect()
    socket.disconnect()
    local.update({ statusBarItems: ['antigravity'] })
    socket.ready()
    await vi.waitFor(() => expect(host.items()).toContain('antigravity'), wait)
    await nextTurn()
    socket.disconnect()
    host.replaceItems(['ports', 'codex'])
    socket.ready()
    await nextTurn()
    expect(host.items()).toEqual(['ports', 'codex'])
    expect(host.writes).toHaveLength(1)
    expect(methods()).toEqual(['status.get', 'ui.setStatusBarItem'])
  })

  it('preserves a concurrent peer’s status-bar edit through the atomic RPC', async () => {
    const host = makeHost({ atomic: true })
    request.mockImplementation(async (method, params) => {
      const response = await host.rpc(method, params)
      if (method === 'status.get' || method === 'ui.get') {
        host.replaceItems(['codex'])
      }
      return response
    })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    connect()
    local.update({ statusBarItems: ['antigravity'] })
    await vi.waitFor(() => expect(host.items()).toContain('antigravity'), wait)
    expect(host.items()).toEqual(['codex', 'antigravity'])
    expect(request.mock.calls).toEqual([
      ['status.get', {}],
      ['ui.setStatusBarItem', { item: 'antigravity', enabled: true }]
    ])
  })

  it('serializes rapid toggles behind the outstanding write', async () => {
    const host = makeHost()
    const local = makeStore([])
    const writeStarted = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    request.mockImplementation(async (method, params) => {
      if (method === 'ui.set' && host.writes.length === 0) {
        writeStarted.resolve()
        await release.promise
      }
      return host.rpc(method, params)
    })
    try {
      await registerRuntimeEnvironmentHandlers(local.store)
      connect()
      local.update({ statusBarItems: ['antigravity'] })
      await vi.waitFor(
        () => expect(request).toHaveBeenCalledWith('ui.set', expect.anything()),
        wait
      )
      await writeStarted.promise
      local.update({ statusBarItems: [] })
      await nextTurn()
      expect(methods()).toEqual(['status.get', 'ui.get', 'ui.set'])
    } finally {
      release.resolve()
    }
    await vi.waitFor(() => expect(host.writes).toHaveLength(2), wait)
    expect(host.writes[0]).toContain('antigravity')
    expect(host.items()).toEqual(['ports', 'codex'])
  })

  it('retries unsuccessful status reads and unsuccessful writes on reconnect', async () => {
    const host = makeHost({ atomic: true })
    request
      .mockRejectedValueOnce(new Error('Disconnected during status request'))
      .mockImplementationOnce(host.rpc)
      .mockResolvedValueOnce({ ok: false, error: { code: 'runtime_error' } })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    const socket = connect()
    local.update({ statusBarItems: ['antigravity'] })
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1), wait)
    socket.disconnect()
    socket.ready()
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3), wait)
    socket.disconnect()
    socket.ready()
    await vi.waitFor(() => expect(host.items()).toContain('antigravity'), wait)
    expect(methods()).toEqual([
      'status.get',
      'status.get',
      'ui.setStatusBarItem',
      'status.get',
      'ui.setStatusBarItem'
    ])
  })

  it('updates the retired opt-in on a legacy host even when its status bar already matches', async () => {
    const host = makeHost({ legacy: true, items: ['ports', 'antigravity'] })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    connect()
    local.update({ statusBarItems: ['antigravity'] })
    await vi.waitFor(() => expect(host.legacyEnabled()).toBe(true), wait)
    expect(host.writes).toHaveLength(0)
    local.update({ statusBarItems: [] })
    await vi.waitFor(() => expect(host.legacyEnabled()).toBe(false), wait)
    expect(host.items()).toEqual(['ports'])
  })

  it('merges the item on a fresh modern host without probing for legacy settings again on each toggle', async () => {
    const host = makeHost({ restoredMarker: false })
    const local = makeStore([])
    await registerRuntimeEnvironmentHandlers(local.store)
    connect()
    local.update({ statusBarItems: ['antigravity'] })
    await vi.waitFor(() => expect(host.items()).toContain('antigravity'), wait)
    local.update({ statusBarItems: [] })
    await vi.waitFor(() => expect(host.items()).toEqual(['ports', 'codex']), wait)
    expect(methods()).toEqual(['status.get', 'ui.get', 'ui.set', 'ui.set', 'ui.get', 'ui.set'])
  })
})
