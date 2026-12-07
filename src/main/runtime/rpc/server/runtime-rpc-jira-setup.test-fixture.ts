import '../dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import { z } from 'zod'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { pairedRuntimeConnectionFromOffer } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { remoteRuntimeE2EEV2HostLatchStore } from '../../../../shared/remote-runtime/e2ee/node/remote-runtime-e2ee-v2-host-latch'
import type * as RequestWebSocket from '../../../../shared/remote-runtime/requests/remote-runtime-request-websocket'
import type * as EnvironmentStore from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { ExpectedRuntimeSourceSchema } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { JIRA_CONNECT, JIRA_MOBILE_SETUP } from '../../../../shared/work-items/jira-mobile-setup'
import type { Store } from '../../../persistence/loading-store/store'
import {
  readSettingsWithRuntimeEnvironmentPreference,
  setRuntimeEnvironmentPreference
} from '../../../ipc/runtime-environments/catalog/runtime-environment-preference'
import { publishHostDescriptor } from '../../hosts/platform-probe/host-descriptor'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  connectPhone,
  pair
} from '../../mobile-desktop-relay/mobile-desktop-relay-phone.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { STATUS_METHODS } from '../methods/host-management/status'
import { JIRA_METHODS } from '../methods/integrations/jira/jira'
import { PAIRING_METHODS } from '../methods/pairing/pairing'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

const { config, sockets } = vi.hoisted(() => {
  const sockets: RequestWebSocket.RemoteRuntimeWebSocket[] = []
  return { config: new Set<string>(), sockets }
})

export const removeFakeServer = () => config.delete('fake-server')
export const capturedRelaySockets = () => sockets
vi.mock(
  '../../../../shared/remote-runtime/requests/remote-runtime-request-websocket',
  async (load) => {
    const actual = await load<typeof RequestWebSocket>()
    return {
      ...actual,
      openRemoteRuntimeWebSocket: (
        ...args: Parameters<typeof actual.openRemoteRuntimeWebSocket>
      ) => {
        const opened = actual.openRemoteRuntimeWebSocket(...args)
        if (opened.ok) {
          sockets.push(opened.socket)
        }
        return opened
      }
    }
  }
)
vi.mock(
  '../../../../shared/remote-runtime/host-store/runtime-environment-store',
  async (actual) => ({
    ...(await actual<typeof EnvironmentStore>()),
    listEnvironments: async () => [...config].map((id) => ({ id })),
    resolveEnvironment: async (_root: string, id: string) => {
      if (!config.has(id)) {
        throw new Error('fake server absent')
      }
      return { id, pairingRevision: 1, source: 'manual' }
    }
  })
)

const openReply = z.lazy(() =>
  z.object({
    ok: z.literal(true),
    result: z.object({
      executionHost: z.string(),
      source: ExpectedRuntimeSourceSchema,
      label: z.string(),
      flowId: z.string().uuid()
    })
  })
)
const prepareReply = z.lazy(() =>
  z.object({ ok: z.literal(true), result: z.object({ lease: z.string().uuid() }) })
)
export const fakeInput = {
  siteUrl: 'https://fixture.invalid',
  email: 'phone@example.invalid',
  apiToken: 'fixture-input',
  authType: 'cloud'
}
const cleanups: (() => Promise<void> | void)[] = []

function profile() {
  const path = mkdtempSync(join(tmpdir(), 'orca-jira-destination-fixture-'))
  cleanups.push(() => rmSync(path, { recursive: true, force: true }))
  return path
}

afterEach(async () => {
  for (const stop of cleanups.splice(0).toReversed()) {
    await stop()
  }
  config.clear()
  sockets.length = 0
  vi.restoreAllMocks()
})

function settingsFor(path: string): RuntimeStore & Pick<Store, 'getSettings' | 'updateSettings'> {
  let settings = getDefaultSettings(path)
  const listeners = new Set<Parameters<Store['onSettingsChanged']>[0]>()
  const preference = {
    getSettings: () => settings,
    updateSettings: (patch, opts) => {
      settings = { ...settings, ...patch }
      if (opts?.notifyListeners) {
        for (const notify of listeners) {
          notify(patch, settings, opts.originWebContentsId)
        }
      }
      return settings
    },
    onSettingsChanged: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  } satisfies Pick<Store, 'getSettings' | 'updateSettings' | 'onSettingsChanged'>
  const unavailable = (): never => {
    throw new Error('This storage operation is outside the Jira socket fixture')
  }
  return {
    ...preference,
    getRepos: () => [],
    getRepo: () => undefined,
    addRepo: unavailable,
    updateRepo: unavailable,
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: unavailable,
    setWorktreeMeta: unavailable,
    removeWorktreeMeta: unavailable,
    getGitHubCache: unavailable
  }
}

export async function fakeHost(installation: string, saves: string[]) {
  const path = profile()
  const store = settingsFor(path)
  const runtime = new OrcaRuntimeService(store)
  runtime.jiraConnect = async () => {
    saves.push(installation)
    return {
      ok: true,
      viewer: {
        accountId: 'fixture-account',
        displayName: 'Fixture user',
        email: 'phone@example.invalid'
      }
    }
  }
  const server = new OrcaRuntimeRpcServer({
    runtime,
    methods: [...STATUS_METHODS, ...PAIRING_METHODS, ...JIRA_METHODS],
    enableWebSocket: true,
    wsPort: 0,
    userDataPath: path
  })
  await server.start()
  cleanups.push(() => server.stop())
  const runtimeId = runtime.getRuntimeId()
  const descriptor = { installationId: installation }
  publishHostDescriptor(runtimeId, descriptor)
  const select = (id: string | null) => setRuntimeEnvironmentPreference(store, path, id, 1)
  const repair = () => readSettingsWithRuntimeEnvironmentPreference(store, path)
  return {
    server,
    descriptor,
    runtime,
    select,
    repair,
    identity: { runtimeId, sourceId: installation }
  }
}

export async function topology() {
  const app = profile()
  setAppEnvironment({
    getPath: () => app,
    getAppPath: () => app,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  const saves: string[] = []
  const desktop = await fakeHost('fake-desktop-installation', saves)
  const host = await fakeHost('fake-server-installation', saves)
  config.add('fake-server')
  const pairing = pair(host.server, 'runtime', 'Relay fixture')
  remoteRuntimeE2EEV2HostLatchStore().latch(pairing.publicKeyB64)
  const connection = pairedRuntimeConnectionFromOffer(pairing)
  desktop.server.setMobileDesktopRelayHosts({
    list: () => ({
      environments: [
        {
          id: 'fake-server',
          name: 'Same display name',
          pairingRevision: 1,
          runtimeId: host.identity.runtimeId
        }
      ],
      statusByEnvironmentId: new Map([
        [
          'fake-server',
          {
            checkedAt: 0,
            status: { ...host.runtime.getStatus(), hostDescriptor: host.descriptor }
          }
        ]
      ]),
      sshTargetLabels: new Map(),
      sshConnectionStates: new Map()
    }),
    resolve: async (environmentId) =>
      environmentId === 'fake-server'
        ? { environmentId, pairingRevision: 1, fence: host.identity.runtimeId, pairing }
        : null,
    requireJiraAvailability: async () => {},
    call: (_host, method, params) =>
      sendRemoteRuntimeRequestOnOwnSocket(connection, method, params, 5_000),
    hostsBrowserPage: () => false,
    onEnvironmentRetired: () => () => {},
    onStatusChanged: () => () => {},
    watchChanges: () => ({ close: () => {}, current: () => true })
  })
  return {
    desktop,
    host,
    saves,
    // Setup can open and authenticate two downstream sockets before the phone receives its reply.
    phone: (on = desktop) =>
      connectPhone(on.server, 'Fake phone', cleanups, { replyTimeoutMs: 7_500 })
  }
}

type Phone = Awaited<ReturnType<typeof connectPhone>>
export async function setup(phone: Phone, name: string) {
  phone.send(`${name}-open`, JIRA_MOBILE_SETUP, { phase: 'open' }, null)
  const open = await phone.next(`${name}-open`)
  expect(open, JSON.stringify(open)).toMatchObject({ ok: true })
  const { result: opened } = openReply.parse(open)
  phone.send(
    `${name}-prepare`,
    JIRA_MOBILE_SETUP,
    { phase: 'prepare', flowId: opened.flowId, source: opened.source },
    null
  )
  const {
    result: { lease }
  } = prepareReply.parse(await phone.next(`${name}-prepare`))
  return { ...opened, lease }
}

export function commit(phone: Phone, id: string, binding: Awaited<ReturnType<typeof setup>>) {
  phone.send(id, JIRA_CONNECT, fakeInput, binding.executionHost, binding.source, undefined, {
    jiraSetupLease: binding.lease
  })
  return phone.next(id)
}
