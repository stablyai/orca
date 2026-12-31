import { afterEach, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppEnvironment } from '#shared/app-lifecycle/app-environment'
import {
  createFakeWindowsSecurity,
  FAKE_USER_SID
} from '#shared/secure-storage/windows-security-addon.test-fixture'
import { hardenedDaclSddl } from '#shared/secure-storage/windows-secure-dacl'
import { credential, refreshedWithoutIdToken } from '../accounts/native-account-test-fixtures'

let dir: string | undefined

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

async function setupWindowsRestoreHarness() {
  vi.resetModules()
  dir = mkdtempSync(join(tmpdir(), 'orca-agy-win-restore-'))
  const homeDir = join(dir, 'home')
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  for (const key of ['SSH_TTY', 'SSH_CLIENT', 'SSH_CONNECTION', 'WSL_DISTRO_NAME', 'WSL_INTEROP']) {
    vi.stubEnv(key, '')
  }
  vi.stubEnv('USERPROFILE', homeDir)
  // Dynamic imports keep Windows singletons and AGY_HOST_SELECTION isolated inside bun-shared.
  const [
    { setAppEnvironment },
    { setSecretStore },
    { setWindowsSecurityForTests },
    { AGY_HOST_SELECTION },
    { getAntigravityAccountService, getAntigravityAccountVaultPath },
    { prepareAntigravityAccountForLaunch, restoreSelectedAntigravityAccount },
    { createAntigravityWindowsCredentialBackend }
  ] = await Promise.all([
    import('#shared/app-lifecycle/app-environment'),
    import('#shared/secure-storage/secret-store'),
    import('#shared/secure-storage/windows-security-addon'),
    import('../accounts/agy-account-selection'),
    import('../accounts/native-account-host'),
    import('../accounts/native-account-launch'),
    import('./native-windows-credentials')
  ])
  const fakeSecurity = createFakeWindowsSecurity()
  const rawRead = fakeSecurity.readGenericCredential
  const rawWrite = fakeSecurity.writeGenericCredential
  const readNative = (): string | null => {
    const bytes = rawRead('gemini:antigravity')
    return bytes ? new TextDecoder().decode(bytes) : null
  }
  const writeNative = (contents: string): void => {
    rawWrite('gemini:antigravity', 'antigravity', Buffer.from(contents))
  }
  setWindowsSecurityForTests(fakeSecurity)
  setSecretStore({
    isEncryptionAvailable: () => true,
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    encryptString: (value) => Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => Buffer.from(value.toString().slice(7), 'base64').toString()
  })
  const environment: AppEnvironment = {
    getPath: (name) => (name === 'home' ? homeDir : join(dir!, 'user-data')),
    getAppPath: () => dir!,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  }
  setAppEnvironment(environment)
  // FakeWindowsSecurity stores DACLs per path and does not follow fs.rename from atomic staging.
  fakeSecurity.dacls.set(getAntigravityAccountVaultPath(), hardenedDaclSddl(FAKE_USER_SID, false))

  return {
    dir,
    homeDir,
    fakeSecurity,
    rawRead,
    rawWrite,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForLaunch,
    restoreSelectedAntigravityAccount,
    createAntigravityWindowsCredentialBackend,
    setWindowsSecurityForTests
  }
}

it('preserves a concurrent standalone Windows sign-in across direct writes and automatic restores', async () => {
  const {
    homeDir,
    fakeSecurity,
    rawWrite,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService,
    prepareAntigravityAccountForLaunch,
    restoreSelectedAntigravityAccount,
    createAntigravityWindowsCredentialBackend
  } = await setupWindowsRestoreHarness()

  const a = credential('a', 1)
  const b = credential('b', 2)
  const standaloneC = credential('c', 3)
  const backend = createAntigravityWindowsCredentialBackend(homeDir, () => false)

  // Intercept publish-time CAS to simulate standalone agy.EXE writing unsaved login C immediately before CredWriteW.
  const rawCas = fakeSecurity.compareAndWriteGenericCredential
  let injectBeforeCas: string | null = null
  let casCalls = 0
  fakeSecurity.compareAndWriteGenericCredential = (target, user, bytes, expected) => {
    casCalls += 1
    if (injectBeforeCas !== null) {
      const injected = injectBeforeCas
      injectBeforeCas = null
      rawWrite(target, 'antigravity', Buffer.from(injected))
    }
    return rawCas(target, user, bytes, expected)
  }

  // 1. Direct backend.write(B, null) with empty slot: standalone C arriving before native CAS is preserved.
  injectBeforeCas = standaloneC
  await expect(backend.write(b, null)).rejects.toThrow(
    'The native Antigravity credential changed during selection; refresh before retrying.'
  )
  expect(readNative()).toBe(standaloneC)

  // 2. Direct backend.write(B, A) with non-null expected: standalone C arriving before native CAS is preserved.
  writeNative(a)
  injectBeforeCas = standaloneC
  await expect(backend.write(b, a)).rejects.toThrow(
    'The native Antigravity credential changed during selection; refresh before retrying.'
  )
  expect(readNative()).toBe(standaloneC)

  // 3. Automatic Windows restore paths (PTY launch, chat/listing, PTY exit) preserve standalone C.
  const service = await getAntigravityAccountService({ runtime: 'host' })
  writeNative(a)
  const accountA = (await service.addCurrentAccount()).activeAccountId!
  writeNative(b)
  const accountB = (await service.addCurrentAccount()).activeAccountId!
  await service.selectAccount(accountA)
  const { getSecretStore } = await import('#shared/secure-storage/secret-store')
  const secrets = getSecretStore()
  const encrypt = secrets.encryptString
  const saves = vi.spyOn(secrets, 'encryptString').mockImplementationOnce(encrypt)
  saves.mockImplementation(() => {
    throw new Error('disk full')
  })
  await expect(service.selectAccount(accountB)).rejects.toThrow('could not be saved')
  expect(await restoreSelectedAntigravityAccount({})).toMatchObject({ key: accountB })
  expect(AGY_HOST_SELECTION.target()).toBeNull()
  saves.mockRestore()
  expect(await restoreSelectedAntigravityAccount({})).toEqual({ key: accountB, target: accountB })
  expect(AGY_HOST_SELECTION.target()).toBe(accountB)

  const refreshedA = refreshedWithoutIdToken(4, 'refresh-1')
  const disposeOld = AGY_HOST_SELECTION.track(accountA)

  // 3a. PTY launch restore.
  writeNative(refreshedA)
  injectBeforeCas = standaloneC
  await expect(prepareAntigravityAccountForLaunch({ command: 'agy.EXE' })).rejects.toThrow(
    'The native Antigravity credential changed during selection; refresh before retrying.'
  )
  expect(readNative()).toBe(standaloneC)

  // 3b. Chat / listing restore.
  writeNative(refreshedA)
  injectBeforeCas = standaloneC
  expect(await restoreSelectedAntigravityAccount({})).toEqual({
    key: '?',
    target: accountB,
    failure: 'The native Antigravity credential changed during selection; refresh before retrying.'
  })
  expect(readNative()).toBe(standaloneC)

  // 3c. Old-account PTY exit restore.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  writeNative(refreshedA)
  const casBeforeExit = casCalls
  injectBeforeCas = standaloneC
  disposeOld()
  await vi.waitFor(() => {
    expect(casCalls).toBe(casBeforeExit + 1)
    expect(warn).toHaveBeenCalledWith(
      "[antigravity] the selected account wasn't put back:",
      expect.any(Error)
    )
  })
  expect(readNative()).toBe(standaloneC)
})

it('fails closed without blind writeGenericCredential when a stale addon lacks compareAndWriteGenericCredential', async () => {
  const {
    homeDir,
    fakeSecurity,
    readNative,
    writeNative,
    createAntigravityWindowsCredentialBackend,
    setWindowsSecurityForTests
  } = await setupWindowsRestoreHarness()

  const a = credential('a', 1)
  const b = credential('b', 2)
  writeNative(a)

  const blindWrite = vi.fn(fakeSecurity.writeGenericCredential)
  fakeSecurity.writeGenericCredential = blindWrite
  fakeSecurity.hasNativeExport = (name) => name !== 'compareAndWriteGenericCredential'
  setWindowsSecurityForTests(fakeSecurity)

  const backend = createAntigravityWindowsCredentialBackend(homeDir, () => false)
  await expect(backend.write(b, a)).rejects.toThrow(
    'The Antigravity Windows credential store could not be updated safely.'
  )
  expect(blindWrite).not.toHaveBeenCalled()
  expect(readNative()).toBe(a)
})

it('reports no switch when Credential Manager refuses an automatic write', async () => {
  const { fakeSecurity, readNative, writeNative, getAntigravityAccountService } =
    await setupWindowsRestoreHarness()
  const { setAntigravityAccountSwitchingEnabled } = await import('../accounts/native-account-host')
  setAntigravityAccountSwitchingEnabled(() => true)
  const a = credential('a', 1)
  const service = await getAntigravityAccountService({ runtime: 'host' })
  writeNative(credential('b', 2))
  const accountB = (await service.addCurrentAccount()).activeAccountId!
  writeNative(a)
  const accountA = (await service.addCurrentAccount()).activeAccountId!

  const cas = fakeSecurity.compareAndWriteGenericCredential
  const refused = new Error('CredWriteW failed with Win32 error 8')
  fakeSecurity.compareAndWriteGenericCredential = () => {
    throw refused
  }
  const switched = vi.fn()
  const guard = { source: accountA, prepare: async () => () => {} }
  await expect(service.selectAccount(accountB, switched, guard)).rejects.toMatchObject({
    message: 'The Antigravity Windows credential store could not be updated.',
    cause: refused
  })
  expect(switched).not.toHaveBeenCalled()
  expect(readNative()).toBe(a)

  fakeSecurity.compareAndWriteGenericCredential = cas
  expect((await service.selectAccount(accountB, switched, guard)).activeAccountId).toBe(accountB)
})

it('pauses 60s after refused Windows CredWriteW switches across real settings saves and moves once writes recover', async () => {
  const {
    homeDir,
    fakeSecurity,
    readNative,
    writeNative,
    AGY_HOST_SELECTION,
    getAntigravityAccountService
  } = await setupWindowsRestoreHarness()
  const [
    { getDefaultSettings },
    { activeCooldownKeys },
    { automaticAccountSwitchAfter },
    { updateSettings },
    { antigravityHostAccountHome },
    { setAntigravityAccountSwitchingEnabled },
    { switchAntigravityAfterLimit },
    { usageLimitAccountSources, withSavedAccounts },
    { createAutomaticSwitchStateKey },
    { createAccountSwitchController },
    { UsageLimitAccountHolds },
    { UsageLimitSweepSchedule },
    { runUsageLimitContinueSweep }
  ] = await Promise.all([
    import('#shared/orca-profiles/constants'),
    import('#shared/settings/account-fallback-cooldowns'),
    import('#shared/settings/host-owned-settings'),
    import('../../persistence/applying-settings/settings-update'),
    import('../acp/antigravity-host-acp'),
    import('../accounts/native-account-host'),
    import('../../providers/accounts/automatic-antigravity-account-switch'),
    import('../../runtime/agent-session/installation/usage-limit-account-usage'),
    import('../../runtime/agent-session/usage-limits/automatic-switch'),
    import('../../native-chat/agent-session-wire/recovery/structured-agent-session-account-switch-controller'),
    import('../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-account-hold'),
    import('../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-schedule'),
    import('../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-sweep')
  ])
  setAntigravityAccountSwitchingEnabled(() => true)
  const a = credential('a', 1)
  const b = credential('b', 2)
  const service = await getAntigravityAccountService({ runtime: 'host' })
  writeNative(b)
  const accountB = (await service.addCurrentAccount()).activeAccountId!
  writeNative(a)
  const accountA = (await service.addCurrentAccount()).activeAccountId!
  await service.selectAccount(accountA)

  let now = 1_800_000_000_000
  const settings = getDefaultSettings(homeDir)
  settings.automaticAccountSwitching = true
  const persisted = { settings, repos: [], ui: {} } as unknown as Parameters<
    typeof updateSettings
  >[0]['state']
  const applySettings = (patch: Partial<typeof settings>) =>
    updateSettings(
      {
        state: persisted,
        bumpLocalWorktreeScanGeneration: () => {},
        removeRetainedBlob: () => {},
        scheduleSave: () => {},
        notifySettingsChanged: () => {}
      },
      patch,
      { notifyListeners: false }
    )
  const sources = withSavedAccounts(
    usageLimitAccountSources({
      rateLimits: () => null,
      settings: () => persisted.settings,
      shellEnvironment: async () => ({}),
      shellEnvironmentRevision: () => 1,
      claudeLaunchEnv: () => ({}),
      processEnvironment: {}
    }),
    () => persisted.settings.antigravityChatAuth
  )
  const stateKey = createAutomaticSwitchStateKey(() => persisted.settings, sources.accountWitness)
  const home = antigravityHostAccountHome(homeDir)
  const transcriptDir = join(
    homeDir,
    '.gemini',
    'antigravity-cli',
    'brain',
    's1',
    '.system_generated',
    'logs'
  )
  mkdirSync(transcriptDir, { recursive: true })
  writeFileSync(join(transcriptDir, 'transcript.jsonl'), '{}\n')
  const cut = {
    turnItemId: 'turn-win',
    chain: 0,
    fence: 1,
    turnEndedAt: now,
    resetsAt: now + 3_600_000
  }
  const record = {
    provider: 'antigravity' as const,
    location: { executionHostId: 'local', workspaceId: 'w', wslDistro: null },
    lease: { runtimeFence: 1 },
    accountHome: home,
    launchedAccount: {
      fence: 1,
      route: 'managed' as const,
      accountId: accountA,
      accountHome: home
    },
    providerHandleChain: [
      {
        linkId: 's1',
        origin: 'created',
        mintedAtFence: 1,
        observedAt: now,
        handle: {
          agent: 'antigravity',
          transport: 'acp',
          nativeId: 's1',
          resumeCursor: JSON.stringify({ v: 1, auth: 'agy-login', model: 'gemini-4-neon-high' })
        }
      }
    ]
  }

  const cas = fakeSecurity.compareAndWriteGenericCredential
  let credWriteAttempts = 0
  let refuseWrite = true
  fakeSecurity.compareAndWriteGenericCredential = (...args) => {
    credWriteAttempts += 1
    if (refuseWrite) {
      throw new Error('CredWriteW failed with Win32 error 8')
    }
    return cas(...args)
  }

  const warnings: string[] = []
  let switchCalls = 0
  const adapter = {
    provider: 'antigravity' as const,
    label: 'Antigravity',
    after: () => automaticAccountSwitchAfter(persisted.settings, 'antigravity'),
    idle: () => true,
    stateKey: () => stateKey('antigravity', `:0:${AGY_HOST_SELECTION.rosterKey()}`),
    cooldownKeys: (at: number) => activeCooldownKeys(persisted.settings, 'antigravity', null, at),
    switch: (request: Parameters<typeof switchAntigravityAfterLimit>[0]) => {
      switchCalls += 1
      return switchAntigravityAfterLimit(request, {
        runtime: {
          requireStore: () => ({
            getSettings: () => persisted.settings,
            updateSettings: applySettings
          }),
          getUsageRateLimits: () => null,
          onAntigravityAccountSwitched: async () => ({})
        },
        settings: () => persisted.settings,
        saveState: applySettings,
        flushState: async () => {},
        launchEnvironment: async () => ({ HOME: homeDir, USERPROFILE: homeDir }),
        now: () => now,
        service
      })
    }
  }
  const hostDeps = {
    store: {
      hostId: 'local',
      getConversation: () => ({ currentFence: 1 }),
      isSessionTabVisible: () => true,
      isSessionInBackground: () => false,
      listVisibleSessionIds: () => ['s1'],
      listBackgroundSessionIds: () => [],
      listRecords: () => [record],
      getRecord: () => record
    },
    logger: {
      warn: (message: string) => {
        warnings.push(message)
      }
    },
    launchAccountHome: async () => home,
    usageLimitAutoContinue: {
      ...sources,
      isEnabled: () => true,
      isAccountSwitchingEnabled: () => true,
      isAutomaticAccountSwitchingOn: () => true,
      isWorkspaceAsleep: () => false,
      automaticSwitchAdapters: new Map([['antigravity', adapter]])
    }
  }
  const context = {
    now: () => now,
    sessions: new Set(['s1']),
    childWorkOpen: () => false,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    conversation: async () => ({ journal: { appendItem: async () => {} } }),
    deps: hostDeps
  }
  const controller = createAccountSwitchController(
    context as never,
    context as never,
    async () => cut,
    () => {}
  )
  const holds = new UsageLimitAccountHolds(async () => false, controller.isMoved)
  const cold = {
    has: () => true,
    readUnread: async () => {},
    readForSweep: async () => cut,
    read: async () => cut,
    noteLoaded: () => {},
    retain: () => {},
    clear: () => {}
  }
  const continued: string[] = []
  const sweepDeps = {
    host: hostDeps,
    sessions: new Map([['s1', {}]]),
    now: () => now,
    serialize: (_id: string, run: () => Promise<unknown>) => run(),
    publish: () => {},
    send: async (input: { envelope: { sessionId: string }; beforeRun?: () => Promise<void> }) => {
      await input.beforeRun?.()
      continued.push(input.envelope.sessionId)
      return { ok: true as const }
    },
    accountSwitch: controller
  }
  let activeSweep: Promise<unknown> | undefined
  const schedule = new UsageLimitSweepSchedule({
    store: hostDeps.store as never,
    cold: cold as never,
    unopenedRoots: undefined,
    warn: (error) => hostDeps.logger.warn(String(error)),
    retainShown: () => {},
    isSessionCachedOrLoaded: () => true,
    sweep: (candidates, scopedIds, onSwept) => {
      const p = runUsageLimitContinueSweep({
        deps: sweepDeps as never,
        holds,
        cold: cold as never,
        attempts: new Map(),
        restarts: new Map(),
        candidates,
        scopedIds,
        onSwept,
        activeCut: (_id, read) => read,
        noteLimitedCut: () => {},
        continuable: () => true,
        eligible: (_id, c): c is typeof cut => c.resetsAt !== undefined,
        publishScheduled: async () => {}
      })
      activeSweep = p
      return p
    }
  })
  const tick = async () => {
    await schedule.tick()
    while (activeSweep) {
      const current = activeSweep
      await current
      await Promise.resolve()
      if (activeSweep === current) {
        activeSweep = undefined
      }
    }
  }

  controller.holdsEnd('s1', cut)
  const verdict = controller.awaitSwitch('s1', cut.turnItemId)
  for (let i = 0; i < 30; i += 1) {
    if (i > 0) {
      now += 10_000
    }
    await tick()
  }
  expect(switchCalls).toBe(5)
  expect(credWriteAttempts).toBe(5)
  expect(warnings.filter((m) => m === 'automatic account switch failed')).toHaveLength(5)
  expect(await Promise.race([verdict, 'pending'])).toBe('stays')
  expect(readNative()).toBe(a)

  refuseWrite = false
  now += 10_000
  await tick()
  expect(switchCalls).toBe(6)
  expect(readNative()).toBe(b)
  expect(AGY_HOST_SELECTION.current()).toBe(accountB)
  expect(continued).toEqual(['s1'])
  expect(await controller.awaitSwitch('s1', cut.turnItemId)).toBe('moved')
})
