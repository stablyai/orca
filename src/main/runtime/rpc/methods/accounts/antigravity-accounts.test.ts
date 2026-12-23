import { mkdtempSync } from 'node:fs'
import { createConnection, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { eraseRpcMethods, type RpcContext } from '../../core'
import { RpcDispatcher } from '../../dispatcher'
import { OrcaRuntimeService } from '../../../orca-runtime'
import type { RuntimeStore } from '../../../construction/runtime-store-contract'
import { OrcaRuntimeRpcServer } from '../../server/runtime-rpc'
import { readRuntimeMetadata } from '../../server/runtime-metadata'
import { credential, harness } from '../../../../antigravity/native-account-test-fixtures'
import {
  antigravityHostAccountHome,
  antigravityHostCatalogFingerprints
} from '../../../../antigravity/antigravity-host-acp'
import { agentModelCatalogFingerprint } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-fingerprint'
import { agentModelCatalogStore as store } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { parseAgyModelListing } from '../../../../antigravity/antigravity-model-listing'
import { antigravityChatSignIn } from '../../../../antigravity/antigravity-chat-account'
import { antigravitySignInHoldsNativeLogin } from '../../../../antigravity/antigravity-chat-sign-in'
import {
  antigravityAgySignIn,
  lastAntigravityAgySignedOut,
  noteAgyLoginChanged
} from '../../../../antigravity/antigravity-chat-route'
import { forgetAgyLogin } from './agy-login-change'
import { AgentModelCatalogUnavailableError } from '../../../../native-chat/agent-model-catalog/agent-model-catalog-unavailable'
import { AGY_HOST_SELECTION } from '../../../../antigravity/agy-account-selection'
import {
  onAgySharedServersRetire,
  type AgySharedServerRetireScope
} from '../../../../antigravity/agy-direct-login-revision'
import {
  automaticAccountSwitchAfter,
  type AutomaticAccountSwitchSettings
} from '../../../../../shared/settings/host-owned-settings'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { fetchAntigravityRateLimits } from '../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher'
import { createAntigravityAccountUsageRecorderForService } from '../../../../rate-limits/providers/antigravity/antigravity-account-usage'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'

vi.mock('../../../../rate-limits/providers/antigravity/antigravity-usage-fetcher', () => ({
  fetchAntigravityRateLimits: vi.fn()
}))

// These account switches use the fixture's login, regardless of which CLI is installed on the host.
vi.mock(
  '../../../../../shared/shell/command-resolution/node-cli-command-async-resolution',
  async (original) => ({
    ...(await original<object>()),
    resolveCliCommandAsync: async (command: string) => command
  })
)

const agy = vi.hoisted(() => new Map<string, unknown>())
const login = vi.hoisted(() => {
  const state: {
    shared: boolean
    env: Promise<NodeJS.ProcessEnv>
    launchStore?: Promise<boolean>
  } = { shared: true, env: Promise.resolve({ HOME: '/Users/shell-home' }) }
  return state
})
vi.mock('../../../agent-session/launch/structured-agent-launch-support', async (original) => ({
  ...(await original<object>()),
  resolveHostStructuredAgentLaunchEnvironment: () => login.env
}))
vi.mock('../../../../antigravity/native-file-credentials', async (original) => ({
  ...(await original<object>()),
  // Orca's own environment by `login.shared`; a launch environment by agy's own SSH rule.
  antigravityUsesFileStoreAsync: async (env: NodeJS.ProcessEnv) =>
    env === process.env ? !login.shared : (login.launchStore ?? Boolean(env.SSH_TTY))
}))
const apiKeyOps = vi.hoisted(() => ({
  saved: false,
  save: vi.fn(async () => {
    apiKeyOps.saved = true
  }),
  clear: vi.fn(async () => {
    apiKeyOps.saved = false
  })
}))
vi.mock('../../../../antigravity/antigravity-chat-api-key', () => ({
  storeAntigravityChatApiKey: apiKeyOps.save,
  clearAntigravityChatApiKey: apiKeyOps.clear,
  readAntigravityChatApiKeyStatus: async () => ({ saved: apiKeyOps.saved, inEnvironment: false })
}))
vi.mock('../../../../antigravity/native-account-host', async (original) => ({
  ...(await original<object>()),
  getAntigravityAccountService: async (target: { runtime: string }) => agy.get(target.runtime)
}))
const signInLaunch = vi.hoisted(() => {
  const env: Record<string, string> = {}
  const spawn = vi.fn(() => {
    throw new Error('agy must not start')
  })
  return { env, spawn }
})
vi.mock('../../../../acp/launch/acp-launch-command', async (original) => ({
  ...(await original<object>()),
  acpHostBackendInput: async () => ({
    command: process.execPath,
    env: signInLaunch.env,
    envToDelete: []
  })
}))
vi.mock('@orca/process-host', async (original) => ({
  ...(await original<object>()),
  spawnProcess: signInLaunch.spawn
}))
const { ANTIGRAVITY_ACCOUNT_METHODS } = await import('./antigravity-accounts')

const context: RpcContext = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reaches the runtime only to show the chat backend, which catches a failed read, and to hand it the switch.
  runtime: { onAntigravityAccountSwitched: async () => ({}) } as unknown as RpcContext['runtime'],
  caller: { kind: 'local-cli' }
}
const select = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
  (method) => method.name === 'accounts.antigravitySelect'
)!
const remove = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
  (method) => method.name === 'accounts.antigravityRemove'
)!
const models = parseAgyModelListing('gemini-4-neon-high\tGemini 4 Neon (high)')
const saveCatalog = (fingerprint: string) => {
  store.recordSuccess(fingerprint, 'antigravity', { models, origin: 'probe' }, 'discovery')
  store.recordSuccess(fingerprint, 'antigravity', { models, origin: 'live-session' }, 'live')
}
async function accounts() {
  const native = harness(credential('a'))
  await native.service.addCurrentAccount()
  native.setNative(credential('b'))
  const { accounts } = await native.service.addCurrentAccount()
  native.setNative(credential('a'))
  const id = (subject: string) => accounts.find((row) => row.subject === subject)!.id
  return { ...native, a: id('a'), b: id('b') }
}

it("selecting another host account lists the host agy catalog again and leaves Orca's homes fresh", async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const [hostAgy] = antigravityHostCatalogFingerprints()
  saveCatalog(hostAgy!)
  saveCatalog('orca-home')
  if ('stream' in select) {
    throw new Error('select streams')
  }
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, context)
  expect([store.shouldRefresh(hostAgy!), store.shouldRefresh('orca-home')]).toEqual([true, false])
})

it("selecting a WSL distro's account reads its agy login only as the switch needs", async () => {
  const wsl = await accounts()
  agy.set('wsl', wsl.service)
  vi.mocked(wsl.backend.read).mockClear()
  if ('stream' in select) {
    throw new Error('select streams')
  }
  await select.handler(
    { target: { runtime: 'wsl', wslDistro: 'Ubuntu' }, accountId: wsl.b },
    context
  )
  expect(vi.mocked(wsl.backend.read).mock.calls.length).toBe(2)
})

it('a person switching the host login dismisses the quota stops up to that switch', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  let settings: AutomaticAccountSwitchSettings = { automaticAccountSwitching: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reaches the runtime for its settings owner and to hand it the switch.
  const runtime = {
    requireStore: () => ({
      getSettings: () => settings,
      updateSettings: (patch: AutomaticAccountSwitchSettings) => {
        settings = { ...settings, ...patch }
      }
    }),
    onAntigravityAccountSwitched: async () => ({})
  } as unknown as RpcContext['runtime']
  if ('stream' in select) {
    throw new Error('select streams')
  }
  const floor = () => automaticAccountSwitchAfter(settings, 'antigravity')
  const pick = (accountId: string) =>
    select.handler({ target: { runtime: 'host' }, accountId }, { ...context, runtime })
  await pick(host.a)
  settings = { automaticAccountSwitching: true }
  await pick(host.a)
  expect(floor()).toBe(0)
  await pick(host.b)
  expect(floor()).toBeGreaterThan(0)
  expect(automaticAccountSwitchAfter(settings, 'claude')).toBe(0)
})

it('reconciles paused Antigravity IDs against live host accounts on remove and list', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const orphans = Array.from({ length: 100 }, (_, i) => `orphan-${i}`)
  let settings: { pausedAccounts?: { antigravity?: string[]; claude?: string[] } } = {
    pausedAccounts: { antigravity: [host.a, host.b, ...orphans], claude: ['c1'] }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: remove/list only read and update pausedAccounts on the runtime store.
  const runtime = {
    requireStore: () => ({
      getSettings: () => settings,
      updateSettings: (patch: typeof settings) => {
        settings = {
          ...settings,
          pausedAccounts: { ...settings.pausedAccounts, ...patch.pausedAccounts }
        }
      }
    }),
    onAntigravityAccountSwitched: async () => ({})
  } as unknown as RpcContext['runtime']
  const list = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityList'
  )!
  if ('stream' in list || 'stream' in remove) {
    throw new Error('list/remove streams')
  }
  await list.handler({ runtime: 'host' }, { ...context, runtime })
  expect(settings.pausedAccounts).toEqual({ antigravity: [host.a, host.b], claude: ['c1'] })
  await remove.handler({ target: { runtime: 'host' }, accountId: host.b }, { ...context, runtime })
  expect(settings.pausedAccounts).toEqual({ antigravity: [host.a], claude: ['c1'] })

  // Empty read-only replies (e.g. inaccessible vault) do not erase paused Antigravity IDs.
  const readCurrent = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityReadCurrent'
  )!
  if ('stream' in readCurrent) {
    throw new Error('readCurrent streams')
  }
  agy.set('host', harness(credential('empty')).service)
  await list.handler({ runtime: 'host' }, { ...context, runtime })
  await readCurrent.handler({ runtime: 'host' }, { ...context, runtime })
  expect(settings.pausedAccounts).toEqual({ antigravity: [host.a], claude: ['c1'] })
})

it('a switch lists again a catalog under a launch HOME sharing the login, not one with its own file', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const shellHome = agentModelCatalogFingerprint({
    agent: 'antigravity',
    accountHome: antigravityHostAccountHome('/Users/shell-home'),
    wslDistro: null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reads only the settings from the runtime's store and hands it the switch.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) }),
    onAntigravityAccountSwitched: async () => ({})
  } as unknown as RpcContext['runtime']
  if ('stream' in select) {
    throw new Error('select streams')
  }
  saveCatalog(shellHome)
  login.shared = false
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, { ...context, runtime })
  expect(store.shouldRefresh(shellHome)).toBe(false)
  login.shared = true
  await select.handler({ target: { runtime: 'host' }, accountId: host.a }, { ...context, runtime })
  expect(store.shouldRefresh(shellHome)).toBe(true)
})

it('a switch never waits for the launch environment, and still lists its HOME again once known', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const shellHome = agentModelCatalogFingerprint({
    agent: 'antigravity',
    accountHome: antigravityHostAccountHome('/Users/shell-home'),
    wslDistro: null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reads only the settings from the runtime's store and hands it the switch.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) }),
    onAntigravityAccountSwitched: async () => ({})
  } as unknown as RpcContext['runtime']
  if ('stream' in select) {
    throw new Error('select streams')
  }
  saveCatalog(shellHome)
  vi.mocked(host.backend.read).mockClear()
  const held = Promise.withResolvers<NodeJS.ProcessEnv>()
  login.env = held.promise
  const selecting = select.handler(
    { target: { runtime: 'host' }, accountId: host.b },
    { ...context, runtime }
  )
  // Switched, reading agy's login only as the switch itself does.
  await vi.waitFor(() => expect(host.getNative()).toBe(credential('b')))
  expect(vi.mocked(host.backend.read).mock.calls.length).toBe(2)
  expect(store.shouldRefresh(shellHome)).toBe(false)
  held.resolve({ HOME: '/Users/shell-home' })
  await selecting
  expect(store.shouldRefresh(shellHome)).toBe(true)
})

it('a switch leaves a launch HOME with its own credential file alone, its listing still running', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const fileHome = agentModelCatalogFingerprint({
    agent: 'antigravity',
    accountHome: antigravityHostAccountHome('/Users/file-home'),
    wslDistro: null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reads only the settings from the runtime's store and hands it the switch.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) }),
    onAntigravityAccountSwitched: async () => ({})
  } as unknown as RpcContext['runtime']
  if ('stream' in select) {
    throw new Error('select streams')
  }
  saveCatalog(fileHome)
  store.relistScope(fileHome)
  void store.refresh(fileHome, 'antigravity', () => new Promise(() => {}))
  login.shared = true
  login.env = Promise.resolve({ HOME: '/Users/file-home', SSH_TTY: '/dev/ttys001' })
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, { ...context, runtime })
  expect(store.isListing(fileHome)).toBe(true)
  expect(store.get(fileHome)?.seen?.models.map((model) => model.id)).toEqual(['gemini-4-neon-high'])
})

it("a Refresh started after a switch lists the new account, even as the launch HOME's check lands", async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const shellHome = agentModelCatalogFingerprint({
    agent: 'antigravity',
    accountHome: antigravityHostAccountHome('/Users/shell-home'),
    wslDistro: null
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: select reads only the settings from the runtime's store and hands it the switch.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) }),
    onAntigravityAccountSwitched: async () => ({})
  } as unknown as RpcContext['runtime']
  if ('stream' in select) {
    throw new Error('select streams')
  }
  saveCatalog(shellHome)
  login.env = Promise.resolve({ HOME: '/Users/shell-home' })
  const check = Promise.withResolvers<boolean>()
  login.launchStore = check.promise
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, { ...context, runtime })
  const b = parseAgyModelListing('gemini-5-b-high\tGemini 5 B (high)')
  const listed = Promise.withResolvers<{ models: typeof b; origin: 'probe' }>()
  let probes = 0
  store.relistScope(shellHome)
  const refresh = store.refresh(shellHome, 'antigravity', () => {
    probes += 1
    return listed.promise
  })
  check.resolve(false)
  await vi.waitFor(() => expect(store.get(shellHome)?.seen).toBeUndefined())
  listed.resolve({ models: b, origin: 'probe' })
  await refresh
  login.launchStore = undefined
  expect(store.get(shellHome)?.models.map((model) => model.id)).toEqual(['gemini-5-b-high'])
  expect(probes).toBe(1)
})

it('selecting another host account clears stale notSignedIn catalog failures and bumps sign-in revision', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const [hostAgy] = antigravityHostCatalogFingerprints()
  store.probeFailed(
    hostAgy!,
    'antigravity',
    new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
  )
  antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
  const before = antigravityChatSignIn.get()
  if ('stream' in select) {
    throw new Error('select streams')
  }
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, context)
  expect(store.failure(hostAgy!)).toBeNull()
  const after = antigravityChatSignIn.get()
  expect(after.revision).toBeGreaterThan(before.revision)
  expect(after.value.auth).not.toBe('signedOut')
})

it('completed in-app Google sign-in keeps immediate auth detection and rechecks signed in', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forgetAgyLogin reads only settings from the runtime store.
  const runtime = {
    requireStore: () => ({
      getSettings: () => ({ antigravityChatAuth: { method: 'oauth-personal' } })
    })
  } as unknown as RpcContext['runtime']
  try {
    antigravityChatSignIn.set({ auth: 'signedOut', flow: null })
    const before = antigravityChatSignIn.get()
    forgetAgyLogin(runtime, { signedIn: true })
    // Caller (`publish`) publishes the revision once, while route state already holds the signed-in proof.
    expect(antigravityChatSignIn.get().revision).toBe(before.revision)
    expect(lastAntigravityAgySignedOut()).toBe(false)
    expect(
      await antigravityAgySignIn({
        command: process.execPath,
        homePath: '/nonexistent-home',
        env: {},
        envToDelete: [],
        stateDirectory: '/nonexistent-state',
        settings: { antigravityChatAuth: { method: 'oauth-personal' } },
        startsProgram: true
      })
    ).toBe('signedIn')
  } finally {
    noteAgyLoginChanged()
    antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  }
})

it('drift-recovery select evicts stale chats/servers, passes from: null and outgoingAccountId: null, and recovers after a failed readback', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  if ('stream' in select || 'stream' in remove) {
    throw new Error('select/remove streams')
  }
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, context)
  await remove.handler({ target: { runtime: 'host' }, accountId: host.a }, context)
  AGY_HOST_SELECTION.note({
    selectedAccountId: host.b,
    accounts: [{ id: host.b, email: 'b@example.invalid' }]
  })
  // Simulate a lingering agy process rewriting removed account A back into Keychain.
  host.setNative(credential('a'))

  const order: string[] = []
  const retired: AgySharedServerRetireScope[] = []
  const stopChanged = AGY_HOST_SELECTION.onChanged(() => order.push('changed'))
  const stopRetire = onAgySharedServersRetire((scope) => {
    order.push('retire')
    retired.push(scope)
  })
  const switchedCalls: unknown[] = []
  const refreshChange = vi.fn(async () => ({}))
  const patchSettings = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests select's runtime hooks for drift recovery.
  const runtime = {
    requireStore: () => ({
      getSettings: () => ({ automaticAccountSwitching: true }),
      updateSettings: patchSettings
    }),
    getUsageRateLimits: () => ({
      refreshForAntigravityAccountChange: refreshChange,
      syncAntigravityAccountsSnapshot: vi.fn(async () => {})
    }),
    onAntigravityAccountSwitched: async (change: unknown) => {
      switchedCalls.push(change)
      return {}
    }
  } as unknown as RpcContext['runtime']

  try {
    await select.handler(
      { target: { runtime: 'host' }, accountId: host.b },
      { ...context, runtime }
    )

    expect(host.getNative()).toBe(credential('b'))
    expect(order).toEqual(['retire', 'changed'])
    expect(retired).toEqual(['all'])
    expect(switchedCalls).toEqual([{ from: null, to: host.b, repair: true }])
    expect(refreshChange).toHaveBeenCalledWith({ runtime: 'host' }, { outgoingAccountId: null })
    expect(patchSettings).not.toHaveBeenCalled()

    // Post-write readback failure on drift recovery retains pending cleanup AND displaced saved account for retry.
    const savedHost = await accounts()
    agy.set('host', savedHost.service)
    await select.handler({ target: { runtime: 'host' }, accountId: savedHost.b }, context)
    AGY_HOST_SELECTION.note({
      selectedAccountId: savedHost.b,
      accounts: [
        { id: savedHost.a, email: 'a@example.invalid' },
        { id: savedHost.b, email: 'b@example.invalid' }
      ]
    })
    order.length = 0
    retired.length = 0
    switchedCalls.length = 0
    savedHost.setNative(credential('a'))
    const realWrite = savedHost.backend.write
    vi.mocked(savedHost.backend.write).mockImplementationOnce(
      async (contents, expected, beforeWrite) => {
        await realWrite(contents, expected, beforeWrite)
        vi.mocked(savedHost.backend.read).mockRejectedValueOnce(
          new Error('transient keychain failure')
        )
      }
    )
    await expect(
      select.handler(
        { target: { runtime: 'host' }, accountId: savedHost.b },
        { ...context, runtime }
      )
    ).rejects.toThrow('transient keychain failure')
    expect(savedHost.getNative()).toBe(credential('b'))
    expect(retired).toEqual(['all'])

    order.length = 0
    retired.length = 0
    await select.handler(
      { target: { runtime: 'host' }, accountId: savedHost.b },
      { ...context, runtime }
    )
    expect(order).toEqual(['retire', 'changed'])
    expect(retired).toEqual(['all'])
    expect(switchedCalls).toEqual([{ from: savedHost.a, to: savedHost.b, repair: true }])
  } finally {
    stopChanged()
    stopRetire()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('re-selecting the already-selected account retires off-account chats and processes without touching matching ones', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  if ('stream' in select) {
    throw new Error('select streams')
  }
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, context)
  AGY_HOST_SELECTION.note({
    selectedAccountId: host.b,
    accounts: [
      { id: host.a, email: 'a@example.invalid' },
      { id: host.b, email: 'b@example.invalid' }
    ]
  })
  const releaseUnknown = AGY_HOST_SELECTION.track('?')

  const order: string[] = []
  const retired: AgySharedServerRetireScope[] = []
  const stopChanged = AGY_HOST_SELECTION.onChanged(() => order.push('changed'))
  const stopRetire = onAgySharedServersRetire((scope) => {
    order.push('retire')
    retired.push(scope)
  })
  const switchedCalls: unknown[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests select's runtime hooks for same-account reconciliation.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) }),
    getUsageRateLimits: () => ({
      refreshForAntigravityAccountChange: vi.fn(async () => ({})),
      syncAntigravityAccountsSnapshot: vi.fn(async () => {})
    }),
    onAntigravityAccountSwitched: async (change: unknown) => {
      switchedCalls.push(change)
      return {}
    }
  } as unknown as RpcContext['runtime']

  try {
    await select.handler(
      { target: { runtime: 'host' }, accountId: host.b },
      { ...context, runtime }
    )
    expect(order).toEqual(['retire', 'changed'])
    expect(retired).toEqual([{ exceptAccountKey: host.b }])
    expect(switchedCalls).toEqual([])

    // Once the off-account process is gone, re-selecting the same account is a clean no-op.
    releaseUnknown()
    order.length = 0
    retired.length = 0
    await select.handler(
      { target: { runtime: 'host' }, accountId: host.b },
      { ...context, runtime }
    )
    expect(order).toEqual([])
    expect(retired).toEqual([])
  } finally {
    releaseUnknown()
    stopChanged()
    stopRetire()
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('removing an inactive host account retires only its shared servers and idle chats without disturbing the selected account', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  if ('stream' in select || 'stream' in remove) {
    throw new Error('select/remove streams')
  }
  await select.handler({ target: { runtime: 'host' }, accountId: host.b }, context)

  const retired: AgySharedServerRetireScope[] = []
  const stopRetire = onAgySharedServersRetire((scope) => retired.push(scope))
  const releaseIdleSession = vi.fn(async () => {})
  const sessionAgent = vi.fn(() => 'antigravity')
  const disposeTracked = AGY_HOST_SELECTION.track(host.a)
  setStructuredAgentSessionHost(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only the session host reads needed by evictRemovedAgyAccount.
    {
      loadedSessionIds: () => ['chat-removed', 'chat-selected'],
      sessionAgent,
      reads: {
        childAccountKey: (id: string) => (id === 'chat-removed' ? host.a : host.b)
      },
      releaseIdleSession
    } as never
  )

  try {
    await remove.handler({ target: { runtime: 'host' }, accountId: host.a }, context)

    expect(retired).toEqual([{ accountKey: host.a }])
    expect(AGY_HOST_SELECTION.matchesMoveFrom(host.a, '')).toBe(true)
    expect(AGY_HOST_SELECTION.matchesMoveFrom(host.b, '')).toBe(false)
    expect(sessionAgent).toHaveBeenCalledExactlyOnceWith('chat-removed')
    expect(releaseIdleSession).toHaveBeenCalledExactlyOnceWith('chat-removed', true, host.a)

    // Once the last tracked process on the removed ID exits, its removed marker is pruned.
    disposeTracked()
    expect(AGY_HOST_SELECTION.matchesMoveFrom(host.a, '')).toBe(false)
  } finally {
    disposeTracked()
    stopRetire()
    setStructuredAgentSessionHost(null)
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('clearing the Gemini API key publishes an invalidation without clearing notSignedIn, while saving clears it', async () => {
  const saveKey = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityChatApiKeySave'
  )!
  const clearKey = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityChatApiKeyClear'
  )!
  if ('stream' in saveKey || 'stream' in clearKey) {
    throw new Error('api key methods stream')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: API key handlers read settings from the runtime store.
  const runtime = {
    requireStore: () => ({
      getSettings: () => ({ antigravityChatAuth: { method: 'oauth-personal' } })
    })
  } as unknown as RpcContext['runtime']
  const [hostAgy] = antigravityHostCatalogFingerprints()
  try {
    antigravityChatSignIn.set({ auth: 'unknown', flow: null })
    store.probeFailed(
      hostAgy!,
      'antigravity',
      new AgentModelCatalogUnavailableError({ reason: 'notSignedIn' })
    )
    const beforeClear = antigravityChatSignIn.get()
    await clearKey.handler(undefined, { ...context, runtime })
    const afterClear = antigravityChatSignIn.get()
    expect(afterClear.revision).toBeGreaterThan(beforeClear.revision)
    expect(afterClear.value.invalidation).toBe((beforeClear.value.invalidation ?? 0) + 1)
    expect(store.failure(hostAgy!)?.unavailable?.reason).toBe('notSignedIn')

    await saveKey.handler({ apiKey: 'test-key' }, { ...context, runtime })
    const afterSave = antigravityChatSignIn.get()
    expect(afterSave.revision).toBeGreaterThan(afterClear.revision)
    expect(afterSave.value.invalidation).toBe(afterClear.value.invalidation)
    expect(store.failure(hostAgy!)).toBeNull()
  } finally {
    store.clearAgentUnavailable('antigravity', 'notSignedIn')
    antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  }
})

it('list after an outside login change marks the new account active with one forced usage fetch, and a second unchanged list runs zero', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const list = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityList'
  )!
  if ('stream' in list) {
    throw new Error('list streams')
  }
  const fetchMock = vi.mocked(fetchAntigravityRateLimits)
  fetchMock.mockReset()
  fetchMock.mockImplementation(async () => ({
    provider: 'antigravity',
    session: null,
    weekly: { usedPercent: 42, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
    buckets: [
      {
        name: 'Gemini models',
        group: 'Gemini models',
        usedPercent: 42,
        windowMinutes: 10_080,
        resetsAt: null,
        resetDescription: null
      }
    ],
    updatedAt: Date.parse('2026-12-01T12:00:00Z'),
    error: null,
    status: 'ok',
    usageMetadata: { source: 'cli', attemptedSources: ['cli'], authProvenance: 'host' }
  }))

  const rateLimits = new RateLimitService()
  rateLimits.setAntigravityAccountUsageRecorder(
    createAntigravityAccountUsageRecorderForService(host.service)
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: list only reaches getUsageRateLimits on the runtime.
  const runtime = {
    getUsageRateLimits: () => rateLimits
  } as unknown as RpcContext['runtime']

  try {
    await rateLimits.syncAntigravityAccountsSnapshot({ runtime: 'host' })
    const initial = await rateLimits.getState()
    expect(initial.antigravityAccounts?.find((row) => row.active)?.accountId).toBe(host.a)
    expect(fetchMock).toHaveBeenCalledTimes(0)

    // Outside login change (e.g. terminal `agy login`) switches native login from a to b.
    host.setNative(credential('b'))
    await list.handler({ runtime: 'host' }, { ...context, runtime })

    await vi.waitFor(async () => {
      const state = await rateLimits.getState()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(state.antigravity?.usageMetadata?.account?.id).toBe(host.b)
      expect(state.antigravityAccounts?.find((row) => row.active)?.accountId).toBe(host.b)
    })

    // Second list with no active account change runs zero forced usage fetches.
    await list.handler({ runtime: 'host' }, { ...context, runtime })
    await rateLimits.syncAntigravityAccountsSnapshot(
      { runtime: 'host' },
      { refreshIfActiveChanged: true }
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  } finally {
    rateLimits.stop()
  }
})

it('refuses to add an account whose agy login would land in another slot than the host reads', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  const start = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityChatSignInStart'
  )!
  if ('stream' in start) {
    throw new Error('sign-in start streams')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sign-in host reads only settings from the runtime store before agy would start.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) })
  } as unknown as RpcContext['runtime']
  vi.stubEnv('AGY_UNIFIED_LOGIN', '')
  vi.stubEnv('SSH_TTY', '')
  const changeAccount = async (env: Record<string, string>) => {
    await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
    signInLaunch.env = env
    await start.handler({ intent: 'changeAccount' }, { ...context, runtime })
    await vi.waitFor(() =>
      expect(antigravityChatSignIn.get().value.flow).toMatchObject({ phase: 'failed' })
    )
    return antigravityChatSignIn.get().value.flow?.error
  }
  // The host's own store and bus; no home or SSH_TTY, so only the unified switch can tell them apart.
  const hostEnv = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !['HOME', 'USERPROFILE', 'SSH_TTY'].includes(entry[0].toUpperCase())
    )
  )
  try {
    expect(await changeAccount({ ...hostEnv, AGY_UNIFIED_LOGIN: '0' })).toContain(
      'different credential authority'
    )
    expect(signInLaunch.spawn).not.toHaveBeenCalled()

    // The same launch with unified sign-in as the host has it gets as far as starting agy.
    expect(await changeAccount(hostEnv)).toBe('agy must not start')
    expect(signInLaunch.spawn).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllEnvs()
    antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  }
})

it('starts no sign-in for a CLI that left the socket while agy’s current login was being saved', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-agy-sign-in-start-'))
  const server = new OrcaRuntimeRpcServer({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Start reads settings only to resolve the mocked launch environment.
    runtime: new OrcaRuntimeService({ getSettings: () => ({}) } as unknown as RuntimeStore),
    methods: ANTIGRAVITY_ACCOUNT_METHODS,
    userDataPath
  })
  await server.start()
  const dispatch = vi.spyOn(RpcDispatcher.prototype, 'dispatch')
  let cli: Socket | undefined
  let saved = false
  const save = host.service.addCurrentAccount.bind(host.service)
  vi.spyOn(host.service, 'addCurrentAccount').mockImplementation(async (options) => {
    // Ctrl+C: the save ends only after the host has seen the CLI's socket close.
    cli?.destroy()
    const hostSawClose = dispatch.mock.calls[0]![1]!.connectionSignal!
    await vi.waitFor(() => expect(hostSawClose.aborted).toBe(true))
    const account = await save(options)
    saved = true
    return account
  })
  try {
    const { authToken, transports } = readRuntimeMetadata(userDataPath)!
    const request = {
      id: 'start',
      authToken,
      method: 'accounts.antigravityChatSignInStart',
      params: { intent: 'changeAccount' }
    }
    cli = createConnection(transports[0]!.endpoint, () => {
      cli?.write(`${JSON.stringify(request)}\n`)
    })
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce())
    await dispatch.mock.results[0]!.value
    expect(saved).toBe(true)
    expect(antigravityChatSignIn.get().value.flow).toBeNull()
    expect(antigravitySignInHoldsNativeLogin()).toBe(false)
  } finally {
    dispatch.mockRestore()
    await server.stop()
    await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
    antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  }
})

it('saves nothing for a Start whose client left while it waited its turn', async () => {
  const host = await accounts()
  agy.set('host', host.service)
  await vi.waitFor(() => expect(antigravitySignInHoldsNativeLogin()).toBe(false))
  antigravityChatSignIn.set({ auth: 'unknown', flow: null })
  const start = eraseRpcMethods(ANTIGRAVITY_ACCOUNT_METHODS).find(
    (method) => method.name === 'accounts.antigravityChatSignInStart'
  )!
  if ('stream' in start) {
    throw new Error('sign-in start streams')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sign-in host reads only settings from the runtime store before agy would start.
  const runtime = {
    requireStore: () => ({ getSettings: () => ({}) })
  } as unknown as RpcContext['runtime']
  let saveFails = (): void => {}
  const save = vi
    .spyOn(host.service, 'addCurrentAccount')
    .mockImplementationOnce(
      () => new Promise((_, reject) => (saveFails = () => reject(new Error('Keychain locked.'))))
    )
  const add = { intent: 'changeAccount' } as const
  const first = start.handler(add, { ...context, runtime })
  await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
  // Another client's Start queues behind that save, and its client leaves (Ctrl+C) before its turn.
  const left = new AbortController()
  const second = start.handler(add, {
    ...context,
    runtime,
    caller: { kind: 'paired-device', deviceId: 'phone' },
    signal: left.signal
  })
  left.abort()
  saveFails()

  await expect(first).rejects.toThrow('Keychain locked.')
  await expect(second).rejects.toMatchObject({ name: 'AbortError' })
  expect(save).toHaveBeenCalledOnce()
  expect(antigravityChatSignIn.get().value.flow).toBeNull()
})
