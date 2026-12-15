import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { AgentLaunchSettingsMutation } from '../../../../../shared/agent-launch/choices/agent-launch-settings'
import type { AgentLaunchSettingsOwner } from '../../agent-launch-settings/agent-launch-settings-transport'
import type { AgentPickerEntry } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionModelCatalogResult } from '../../../../../shared/agent-session/agent-session-wire'

const h = vi.hoisted(
  (): {
    store: Set<(state: { settings: Partial<GlobalSettings> }) => void>
    launch: Set<(owner: AgentLaunchSettingsOwner, mutation?: AgentLaunchSettingsMutation) => void>
    contact: Set<() => void>
    agySignIn: Set<() => void>
    agyObserve: { target: unknown; released: boolean }[]
    state: { settings: Partial<GlobalSettings> }
    agyVersion: number
    caps: readonly string[] | undefined
    agents: readonly { agent: string }[] | undefined
    rpc: ReturnType<typeof vi.fn>
  } => ({
    store: new Set(),
    launch: new Set(),
    contact: new Set(),
    agySignIn: new Set(),
    agyObserve: [],
    state: { settings: {} },
    agyVersion: 0,
    caps: undefined,
    agents: undefined,
    rpc: vi.fn()
  })
)

const sub = <T>(set: Set<T>, fn: T) => (set.add(fn), () => set.delete(fn))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => h.state,
    subscribe: (l: (s: { settings: Partial<GlobalSettings> }) => void) => sub(h.store, l)
  }
}))
vi.mock('@/store/slices/runtime-status/views/runtime-status-owner', () => ({
  readRuntimeHostStatusEntry: () =>
    h.caps
      ? {
          status: { runtimeId: 'rt-1', capabilities: h.caps },
          hostContactEpoch: 1,
          connectionGeneration: 1
        }
      : undefined
}))
vi.mock('../../hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (_id: string, l: () => void) => sub(h.contact, l)
}))
vi.mock('../../hosts/capabilities/local-runtime-capabilities', () => ({
  readLocalRuntimeCapabilitiesOrUnknown: () => null,
  subscribeLocalRuntimeCapabilitiesKnown: () => () => {}
}))
vi.mock('../agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgentsForRuntime: () => h.agents,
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
    h.agyObserve.push(entry)
    return () => (entry.released = true)
  },
  readAntigravityChatCatalogVersion: () => h.agyVersion,
  subscribeAntigravityChatSignIns: (l: () => void) => sub(h.agySignIn, l)
}))
vi.mock('../requests/structured-agent-session-call', () => ({ callStructuredAgentSession: h.rpc }))

import { observeAgentPickerAcquisition } from '@/components/agent/agent-launch-picker-acquisition'
import { readModelMenuCatalog } from './model-menu-catalog-read'
import { modelMenuRequestContext, subscribeModelMenuInvalidation } from './model-menu-invalidation'

const LOCAL = { kind: 'local' } as const
const REMOTE = { kind: 'environment', environmentId: 'env-1' } as const
const emitLaunch = (envId: string, mutation?: AgentLaunchSettingsMutation) =>
  Array.from(h.launch).forEach((l) => l({ environmentId: envId }, mutation))
const updateSettings = (next: Partial<GlobalSettings>) => {
  h.state.settings = next
  h.store.forEach((l) => l(h.state))
}
const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

describe('model-menu-invalidation', () => {
  beforeEach(() => {
    h.store.clear()
    h.launch.clear()
    h.contact.clear()
    h.agySignIn.clear()
    h.agyObserve.length = 0
    h.state.settings = {}
    h.agyVersion = 0
    h.caps = [ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY]
    h.agents = undefined
    h.rpc.mockReset()
  })

  it('scopes modelMenuRequestContext per canonical agent without leaking unrelated changes', () => {
    const claudeBefore = modelMenuRequestContext(LOCAL, 'claude')
    const codexBefore = modelMenuRequestContext(LOCAL, 'codex')
    const agyBefore = modelMenuRequestContext(LOCAL, 'antigravity')
    updateSettings({ activeClaudeManagedAccountId: 'acct-2' })
    expect(modelMenuRequestContext(LOCAL, 'claude')).not.toBe(claudeBefore)
    expect(modelMenuRequestContext(LOCAL, 'codex')).toBe(codexBefore)
    expect(modelMenuRequestContext(LOCAL, 'antigravity')).toBe(agyBefore)
    updateSettings({
      activeClaudeManagedAccountId: 'acct-2',
      antigravityChatAuth: { method: 'oauth-personal' }
    })
    expect(modelMenuRequestContext(LOCAL, 'antigravity')).not.toBe(agyBefore)
    expect(modelMenuRequestContext(LOCAL, 'codex')).toBe(codexBefore)
    const codexPreShell = modelMenuRequestContext(LOCAL, 'codex')
    updateSettings({
      activeClaudeManagedAccountId: 'acct-2',
      antigravityChatAuth: { method: 'oauth-personal' },
      httpProxyUrl: 'http://proxy.internal:8080'
    })
    expect(modelMenuRequestContext(LOCAL, 'codex')).not.toBe(codexPreShell)
  })

  it('invalidates paired command, env, arguments, user-arguments, and launch-choices userArgs', () => {
    const events: (readonly string[] | 'all')[] = []
    const stop = subscribeModelMenuInvalidation(REMOTE, (agents) =>
      events.push(agents ? [...agents].sort() : 'all')
    )
    expect(h.agyObserve).toEqual([{ target: REMOTE, released: false }])
    h.agyVersion = 1
    h.agySignIn.forEach((l) => l())
    emitLaunch('env-1', { type: 'command', agent: 'claude-agent-teams', value: '/bin/claude' })
    emitLaunch('env-1', { type: 'arguments', agent: 'claude', value: '--settings a.json' })
    emitLaunch('env-1', { type: 'user-arguments', agent: 'codex', value: '--profile fast' })
    emitLaunch('env-1', { type: 'launch-choices', agent: 'claude', userArgs: '--settings b.json' })
    emitLaunch('env-1', { type: 'launch-choices', agent: 'claude', patch: {} })
    emitLaunch('env-other', { type: 'command', agent: 'codex', value: '/bin/codex' })
    expect(events).toEqual([['antigravity'], ['claude'], ['claude'], ['codex'], ['claude']])
    stop()
    expect(h.agyObserve[0].released).toBe(true)
  })

  it('observes Antigravity sign-in only when host capability and agent scope require it', () => {
    h.caps = []
    const stopUnsupported = subscribeModelMenuInvalidation(REMOTE, () => {})
    expect(h.agyObserve).toHaveLength(0)
    h.caps = [ANTIGRAVITY_CHAT_SIGN_IN_RUNTIME_CAPABILITY]
    h.contact.forEach((l) => l())
    expect(h.agyObserve).toEqual([{ target: REMOTE, released: false }])
    stopUnsupported()
    expect(h.agyObserve[0].released).toBe(true)

    h.agyObserve.length = 0
    h.agents = [{ agent: 'claude' }]
    const stopWithoutAgy = subscribeModelMenuInvalidation(REMOTE, () => {})
    const stopCodexOnly = subscribeModelMenuInvalidation(REMOTE, () => {}, 'codex')
    expect(h.agyObserve).toHaveLength(0)
    stopWithoutAgy()
    stopCodexOnly()
  })

  it('starts a fresh replacement read on paired launch mutation instead of joining the withdrawn request', async () => {
    const first = Promise.withResolvers<AgentSessionModelCatalogResult>()
    const second = Promise.withResolvers<AgentSessionModelCatalogResult>()
    h.rpc.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise)
    const entry: AgentPickerEntry = {
      agent: 'claude',
      label: 'Claude',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: { options: {} },
      structured: { options: {} },
      catalog: { origin: 'unknown' }
    }
    let shown: AgentPickerEntry[] = []
    const stop = observeAgentPickerAcquisition(
      'paired-mutation-mid-read',
      [entry],
      {
        catalog: (e, wait, signal) =>
          readModelMenuCatalog({ target: REMOTE, agent: e.agent }, wait, signal),
        subscribeInvalidation: (listener) => subscribeModelMenuInvalidation(REMOTE, listener),
        support: async () => undefined
      },
      { publish: (entries) => (shown = entries), selected: () => 'claude' }
    )
    await flush()
    expect(h.rpc).toHaveBeenCalledTimes(1)
    emitLaunch('env-1', { type: 'command', agent: 'claude', value: '/usr/local/bin/claude' })
    await flush()
    expect(h.rpc).toHaveBeenCalledTimes(2)
    first.resolve({
      origin: 'probe',
      fetchedAt: 1,
      models: [{ id: 'stale-model', label: 'Stale', isDefault: true, efforts: [] }]
    })
    second.resolve({
      origin: 'probe',
      fetchedAt: 2,
      models: [{ id: 'fresh-model', label: 'Fresh', isDefault: true, efforts: [] }]
    })
    await flush()
    expect(shown[0].catalogRead).toBe('settled')
    expect(shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id).toBe(
      'fresh-model'
    )
    stop()
  })
})
