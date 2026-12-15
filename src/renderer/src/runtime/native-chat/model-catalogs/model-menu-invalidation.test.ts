import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY as CAP } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { AgentLaunchSettingsOwner } from '../../agent-launch-settings/agent-launch-settings-transport'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'

const h = vi.hoisted(() => {
  const box: {
    settings: Partial<GlobalSettings>
    caps?: readonly string[]
    agents?: readonly { agent: string }[]
    agyVersion: number
  } = { settings: {}, agyVersion: 0 }
  return {
    box,
    store: new Set<(s: { settings: Partial<GlobalSettings> }) => void>(),
    launch: new Set<(o: AgentLaunchSettingsOwner, m?: AgentLaunchSettingsMutation) => void>(),
    contact: new Set<() => void>(),
    status: new Set<(c: { ids: ReadonlySet<string> }) => void>(),
    agySignIn: new Set<() => void>(),
    observe: new Array<{ target: unknown; released: boolean }>(),
    rpc: vi.fn()
  }
})
const sub = <T>(set: Set<T>, fn: T) => (set.add(fn), () => set.delete(fn))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => h.box,
    subscribe: (l: (s: { settings: Partial<GlobalSettings> }) => void) => sub(h.store, l)
  }
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  appRuntimeStatusSubscriptions: () => ({
    subscribeStatusChanges: (l: (c: { ids: ReadonlySet<string> }) => void) => sub(h.status, l)
  }),
  readRuntimeHostStatusEntry: () =>
    h.box.caps && {
      status: { runtimeId: 'rt-1', capabilities: h.box.caps },
      hostContactEpoch: 1,
      connectionGeneration: 1
    }
}))
vi.mock('../../hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (_id: string, l: () => void) => sub(h.contact, l)
}))
vi.mock('../../hosts/capabilities/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => null,
  subscribeLocalRuntimeCapabilitiesKnown: () => () => {}
}))
vi.mock('../agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgentsForRuntime: () => h.box.agents,
  subscribeHostStructuredAgents: () => () => {}
}))
vi.mock('../../rpc/environment-revisions/runtime-environment-revision', () => ({
  runtimeEnvironmentContinuityStamp: () => 'rev-1'
}))
vi.mock('../../agent-launch-settings/agent-launch-settings-transport', () => ({
  subscribeHostAgentLaunchSettings: (
    l: (o: AgentLaunchSettingsOwner, m?: AgentLaunchSettingsMutation) => void
  ) => sub(h.launch, l)
}))
vi.mock('../../provider-accounts/sign-in/antigravity-chat-sign-in-status', () => ({
  observeAntigravityChatSignIn: (target: unknown) => {
    const entry = { target, released: false }
    h.observe.push(entry)
    return () => (entry.released = true)
  },
  readAntigravityChatCatalogVersion: () => h.box.agyVersion,
  subscribeAntigravityChatSignIns: (l: () => void) => sub(h.agySignIn, l)
}))
vi.mock('../requests/structured-agent-session-call', () => ({ callStructuredAgentSession: h.rpc }))

import { observeAgentPickerAcquisition } from '@/components/agent/agent-launch-picker-acquisition'
import { readModelMenuCatalog } from './model-menu-catalog-read'
import { modelMenuRequestContext, subscribeModelMenuInvalidation } from './model-menu-invalidation'

const LOCAL = { kind: 'local' } as const
const env = (environmentId: string) => ({ kind: 'environment', environmentId }) as const
const REMOTE = env('env-1')
const noop = () => {}
const CLAUDE: AgentPickerEntry = {
  agent: 'claude',
  label: 'Claude',
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: { options: {} },
  structured: { options: {} },
  catalog: { origin: 'unknown' }
}
const emitLaunch = (envId: string, m?: AgentLaunchSettingsMutation) =>
  Array.from(h.launch).forEach((l) => l({ environmentId: envId }, m))
const fireStatus = () => h.status.forEach((l) => l({ ids: new Set(['env-1']) }))
const setSettings = (next: Partial<GlobalSettings>) => {
  h.box.settings = next
  h.store.forEach((l) => l(h.box))
}
const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}
const probe = (id: string, fetchedAt: number): AgentSessionModelCatalogResult => ({
  origin: 'probe',
  fetchedAt,
  models: [{ id, label: id, isDefault: true, efforts: [] }]
})

beforeEach(() => {
  ;[h.store, h.launch, h.contact, h.status, h.agySignIn].forEach((s) => s.clear())
  h.observe.length = 0
  Object.assign(h.box, { settings: {}, agyVersion: 0, caps: [CAP], agents: undefined })
  h.rpc.mockReset()
})
it('scopes local context per canonical agent and invalidates paired launch args/commands', () => {
  const ctx = (a: string) => modelMenuRequestContext(LOCAL, a)
  const [c0, x0, a0] = ['claude', 'codex', 'antigravity'].map(ctx)
  setSettings({ agentCmdOverrides: { 'claude-agent-teams': '/custom/claude' } })
  expect([ctx('claude') !== c0, ctx('codex'), ctx('antigravity')]).toEqual([true, x0, a0])
  setSettings({ antigravityChatAuth: { method: 'oauth-personal' } })
  expect([ctx('antigravity') !== a0, ctx('codex')]).toEqual([true, x0])
  setSettings({ httpProxyUrl: 'http://proxy.internal:8080' })
  expect(ctx('codex')).not.toBe(x0)
  const events: (readonly string[] | 'all')[] = []
  const stop = subscribeModelMenuInvalidation(REMOTE, (a) => events.push(a ? [...a].sort() : 'all'))
  expect(h.observe).toEqual([{ target: REMOTE, released: false }])
  h.box.agyVersion = 1
  h.agySignIn.forEach((l) => l())
  const mutations: AgentLaunchSettingsMutation[] = [
    { type: 'command', agent: 'claude-agent-teams', value: '/bin/claude' },
    { type: 'arguments', agent: 'claude', value: '--settings a.json' },
    { type: 'user-arguments', agent: 'codex', value: '--profile fast' },
    { type: 'launch-choices', agent: 'claude', userArgs: '--settings b.json' },
    { type: 'launch-choices', agent: 'claude', patch: {} }
  ]
  mutations.forEach((m) => emitLaunch('env-1', m))
  emitLaunch('env-other', { type: 'command', agent: 'codex', value: '/bin/codex' })
  expect(events).toEqual([['antigravity'], ['claude'], ['claude'], ['codex'], ['claude']])
  const activeCtx = modelMenuRequestContext(REMOTE, 'claude')
  for (let i = 0; i < 600; i++) {
    const id = `env-churn-${i}`
    const release = subscribeModelMenuInvalidation(env(id), noop, 'claude')
    emitLaunch(id, { type: 'command', agent: 'claude', value: '/bin/claude' })
    release()
  }
  expect(modelMenuRequestContext(REMOTE, 'claude')).toBe(activeCtx)
  stop()
  expect([modelMenuRequestContext(REMOTE, 'claude') !== activeCtx, h.observe[0].released]).toEqual([
    true,
    true
  ])
})
it('tracks Antigravity capability gain/loss, refreshes agents, and detaches abandoned pending reads', async () => {
  h.box.caps = []
  const stop = subscribeModelMenuInvalidation(REMOTE, noop)
  expect(h.observe).toHaveLength(0)
  h.box.caps = [CAP]
  fireStatus()
  expect(h.observe).toEqual([{ target: REMOTE, released: false }])
  h.box.caps = []
  fireStatus()
  expect(h.observe[0].released).toBe(true)
  stop()
  h.observe.length = 0
  Object.assign(h.box, { caps: [CAP], agents: [{ agent: 'claude' }] })
  const stopRelearn = subscribeModelMenuInvalidation(REMOTE, noop)
  const stopCodexOnly = subscribeModelMenuInvalidation(REMOTE, noop, 'codex')
  expect(h.observe).toHaveLength(0)
  h.box.agents = undefined
  h.contact.forEach((l) => l())
  expect(h.observe).toEqual([{ target: REMOTE, released: false }])
  stopRelearn()
  stopCodexOnly()
  expect(h.observe[0].released).toBe(true)
  h.observe.length = 0
  h.box.caps = []
  const deferred = Promise.withResolvers<AgentSessionModelCatalogResult>()
  h.rpc.mockImplementationOnce(() => deferred.promise)
  const [c1, c2] = [new AbortController(), new AbortController()]
  const reads = [c1, c2].map((c) =>
    readModelMenuCatalog({ target: REMOTE, agent: 'antigravity' }, true, c.signal)
  )
  await flush()
  c1.abort()
  expect(h.status.size).toBe(1)
  c2.abort()
  h.box.caps = [CAP]
  fireStatus()
  expect([h.status.size, h.observe.length]).toEqual([0, 0])
  deferred.resolve(probe('late', 1))
  expect(await Promise.all(reads)).toEqual([undefined, undefined])
})
it('mid-read invalidations retire old request before requeue and settle replacement', async () => {
  const cases = [
    [
      'paired launch command',
      REMOTE,
      () => emitLaunch('env-1', { type: 'command', agent: 'claude', value: '/bin/claude' })
    ],
    [
      'local claude-agent-teams edit',
      LOCAL,
      () => setSettings({ agentCmdOverrides: { 'claude-agent-teams': '/bin/claude' } })
    ],
    ['WSL contact regained with unchanged status', REMOTE, () => h.contact.forEach((l) => l())]
  ] as const
  for (const [name, target, trigger] of cases) {
    const [first, second] = [0, 1].map(() =>
      Promise.withResolvers<AgentSessionModelCatalogResult>()
    )
    h.rpc
      .mockReset()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise)
    let shown: AgentPickerEntry[] = []
    const stop = observeAgentPickerAcquisition(
      `mid-read-${name}`,
      [CLAUDE],
      {
        catalog: (e, wait, signal) =>
          readModelMenuCatalog({ target, agent: e.agent }, wait, signal),
        subscribeInvalidation: (listener) => subscribeModelMenuInvalidation(target, listener),
        support: async () => undefined
      },
      { publish: (entries) => (shown = entries), selected: () => 'claude' }
    )
    onTestFinished(stop)
    await flush()
    expect(h.rpc).toHaveBeenCalledTimes(1)
    trigger()
    await flush()
    expect(h.rpc).toHaveBeenCalledTimes(2)
    first.resolve(probe('stale-model', 1))
    second.resolve(probe('fresh-model', 2))
    await flush()
    expect([
      shown[0].catalogRead,
      shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id
    ]).toEqual(['settled', 'fresh-model'])
    stop()
  }
})
