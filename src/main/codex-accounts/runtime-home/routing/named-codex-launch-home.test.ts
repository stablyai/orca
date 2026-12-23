import { expect, it, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { aId, auth, fixture, read, target } from './named-codex-launch-home.test-fixture'
import {
  getRuntimeCodexAuthPath,
  getSharedRuntimeAuthProvenancePath,
  testState
} from '../runtime-home-service-test-harness'

it.each([false, true])(
  'prepares only the requested home on desktop and orcad (shared=%s)',
  async (shared) => {
    const { a, b, system, store, desktop, orcad } = await fixture(shared)
    const input = { launchEnv: {}, targetAccount: target(aId), pollWindowsSandboxMarker: false }
    const unchanged = () => [
      store.getSettings().activeCodexManagedAccountIdsByRuntime?.host,
      ...[
        join(b, 'auth.json'),
        join(b, 'config.toml'),
        join(system, 'auth.json'),
        getRuntimeCodexAuthPath(),
        getSharedRuntimeAuthProvenancePath()
      ].map((path) => (existsSync(path) ? read(path) : null))
    ]
    if (!shared) {
      mkdirSync(join(a, 'sessions'), { recursive: true })
      writeFileSync(join(a, 'sessions', 'private.jsonl'), 'private')
    }
    const before = unchanged()
    expect(before[0]).toBe('B')
    expect(await desktop.prepareCodexStructuredLaunch(input)).toBe(a)
    const config = join(a, 'config.toml')
    expect(read(config)).toContain('model = "synthetic"')
    if (process.platform !== 'win32') {
      expect(read(config)).toContain('daemon_auto_start = false')
    }
    expect(read(join(a, 'rules', '_orca-global-global.rules'))).toBe('synthetic rule')
    if (shared) {
      expect(realpathSync(join(a, 'sessions'))).toBe(realpathSync(join(system, 'sessions')))
    } else {
      expect(realpathSync(join(a, 'sessions'))).toBe(join(realpathSync(a), 'sessions'))
      expect(read(join(a, 'sessions', 'private.jsonl'))).toBe('private')
      expect(existsSync(join(system, 'sessions', 'private.jsonl'))).toBe(false)
    }
    const remote = orcad(null)!.runtimeDeps
    expect(await remote.prepareCodexStructuredLaunch(input)).toBe(a)
    const systemInput = {
      ...input,
      launchEnv: {
        CODEX_HOME: system,
        HOME: testState.fakeHomeDir,
        USERPROFILE: testState.fakeHomeDir
      },
      targetAccount: target(null)
    }
    await expect(
      desktop.prepareCodexStructuredLaunch({ ...systemInput, launchEnv: { CODEX_HOME: b } })
    ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    expect(await desktop.prepareCodexStructuredLaunch(systemInput)).toBeNull()
    expect(await remote.prepareCodexStructuredLaunch(systemInput)).toBeNull()
    expect(read(join(system, 'config.toml'))).not.toContain('daemon_auto_start')
    expect(orcad(null, true)).toBeNull()
    const pushed = orcad(b)!.runtimeDeps
    await expect(pushed.prepareCodexStructuredLaunch(input)).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
    expect(await pushed.prepareCodexStructuredLaunch({ launchEnv: {} })).toBe(b)
    expect(unchanged()).toEqual(before)
    const { codexReplayAccount, fencedCodexLaunchPreparer } =
      await import('../../../codex/structured/launch/codex-structured-launch-account')
    const replay = fencedCodexLaunchPreparer(
      desktop.prepareCodexStructuredLaunch,
      await codexReplayAccount({ codexHome: a })
    )!
    const stamp = () => statSync(config, { bigint: true }).ctimeNs
    const prior = stamp()
    writeFileSync(join(system, 'rules', 'global.rules'), 'changed')
    expect(await replay(input)).toBe(a)
    expect(stamp()).toBe(prior)
    expect(read(join(a, 'rules', '_orca-global-global.rules'))).toBe('synthetic rule')
    writeFileSync(config, 'model = "changed"\n')
    await expect(replay(input)).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
  }
)

it('refuses a lost attempt, a replaced login, a foreign marker and a missing home without falling back', async () => {
  const { a, b, desktop, store } = await fixture(false)
  const input = { launchEnv: {}, targetAccount: target(aId) }
  const refused = { reason: 'accountSwitchInProgress' }
  let current = true
  await expect(
    desktop.prepareCodexStructuredLaunch({
      ...input,
      targetAccount: { accountId: aId, current: () => current },
      assertHome: async () => {
        current = false
      }
    })
  ).rejects.toMatchObject(refused)
  await expect(
    desktop.prepareCodexStructuredLaunch({
      ...input,
      assertHome: async () => {
        writeFileSync(join(a, 'auth.json'), auth('B'))
      }
    })
  ).rejects.toMatchObject(refused)
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject(refused)
  writeFileSync(join(a, 'auth.json'), auth(aId))
  writeFileSync(join(a, '.orca-managed-home'), 'B\n')
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject(refused)
  renameSync(a, `${a}-gone`)
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject(refused)
  expect(store.getSettings().activeCodexManagedAccountId).toBe('B')
  expect(read(join(b, 'auth.json'))).toBe(auth('B'))
})

it.each(['apikey', undefined])(
  'rejects leftover tokens behind an API key (mode=%s)',
  async (auth_mode) => {
    const { a, desktop } = await fixture(false)
    const mixed = { ...JSON.parse(auth(aId)), auth_mode, OPENAI_API_KEY: 'synthetic' }
    writeFileSync(join(a, 'auth.json'), JSON.stringify(mixed))
    const input = { launchEnv: {}, targetAccount: target(aId) }
    await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject({
      reason: 'accountSwitchInProgress'
    })
  }
)

it('accepts System Default without a stored file and through a link, fencing changes', async () => {
  const { system, desktop, b } = await fixture(false)
  const { advanceCodexAuthEpochForHome } =
    await import('../../../codex/structured/launch/codex-auth-epoch')
  const file = join(system, 'auth.json')
  const linked = join(testState.fakeHomeDir, 'linked.json')
  renameSync(file, linked)
  const launchEnv = { CODEX_HOME: system }
  let check!: (path: string | null) => Promise<void>
  const onVerified = (verify: typeof check) => {
    check = verify
  }
  const input = { launchEnv, targetAccount: target(null), onVerified }
  const start = () => desktop.prepareCodexStructuredLaunch(input)
  writeFileSync(join(system, 'config.toml'), 'model_provider = "custom"\n')
  await expect(start()).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
  writeFileSync(join(system, 'config.toml'), 'model_provider = "openai"\n')
  expect(await start()).toBeNull()
  launchEnv.CODEX_HOME = b
  await expect(check(null)).rejects.toThrow()
  launchEnv.CODEX_HOME = system
  if (process.platform !== 'win32') {
    symlinkSync(linked, file)
  }
  expect(await start()).toBeNull()
  advanceCodexAuthEpochForHome(system)
  await expect(check(null)).rejects.toThrow()
})

it('refuses fresh and reused launches without replacing an unrelated history link', async () => {
  const { a, desktop } = await fixture(true)
  const own = join(testState.fakeHomeDir, 'own')
  mkdirSync(own)
  symlinkSync(own, join(a, 'sessions'), 'junction')
  const input = { launchEnv: {}, targetAccount: target(aId) }
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toThrow('selected store')
  expect(realpathSync(join(a, 'sessions'))).toBe(realpathSync(own))
  await expect(
    desktop.prepareCodexStructuredLaunch({
      ...input,
      reusePreparedLaunch: true,
      assertHome: () => {}
    })
  ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
})

it.each([false, true])(
  'fences a store retarget during hook admission (named=%s)',
  async (named) => {
    const { system, desktop } = await fixture(true)
    const alias = join(testState.fakeHomeDir, 'selected')
    const next = join(testState.fakeHomeDir, 'next')
    mkdirSync(next)
    symlinkSync(system, alias, 'junction')
    vi.stubEnv('CODEX_HOME', alias)
    const admission = await import('../../../agent-hooks/installation/agent-hook-birth-proof')
    vi.spyOn(admission, 'pendingAgentHookBirthProof').mockImplementationOnce(async () => {
      rmSync(alias)
      symlinkSync(next, alias, 'junction')
    })
    await expect(
      desktop.prepareCodexStructuredLaunch({
        launchEnv: {},
        targetAccount: named ? target(aId) : undefined
      })
    ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
    expect(realpathSync(alias)).toBe(realpathSync(next))
  }
)

it('rejects a retargeted config source in the worker even with private history', async () => {
  const { a, system, desktop } = await fixture(false)
  const alias = join(testState.fakeHomeDir, 'selected')
  const next = join(testState.fakeHomeDir, 'next')
  mkdirSync(join(next, 'rules'), { recursive: true })
  writeFileSync(join(next, 'config.toml'), 'model = "other"\n')
  writeFileSync(join(next, 'rules', 'other.rules'), 'other')
  symlinkSync(system, alias, 'junction')
  vi.stubEnv('CODEX_HOME', alias)
  const worker =
    await import('../../../codex/trust/project-trust/codex-project-trust-worker-client')
  const run = worker.runCodexHookPassOnTrustWorker
  vi.spyOn(worker, 'runCodexHookPassOnTrustWorker').mockImplementationOnce((request) => {
    rmSync(alias)
    symlinkSync(next, alias, 'junction')
    return run(request)
  })
  await expect(
    desktop.prepareCodexStructuredLaunch({ launchEnv: {}, targetAccount: target(aId) })
  ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
  expect(existsSync(join(a, 'config.toml'))).toBe(false)
  expect(existsSync(join(a, 'rules', '_orca-global-other.rules'))).toBe(false)
})

it('leaves a local edit pending when the attempt expires during hook admission', async () => {
  const { a, system, desktop } = await fixture(false)
  const admission = await import('../../../agent-hooks/installation/agent-hook-birth-proof')
  let live = true
  const input = { launchEnv: {}, targetAccount: { accountId: aId, current: () => live } }
  await desktop.prepareCodexStructuredLaunch(input)
  const config = join(a, 'config.toml')
  const source = join(system, 'config.toml')
  const before = read(source)
  writeFileSync(config, read(config).replace('synthetic', 'edited'))
  vi.spyOn(admission, 'pendingAgentHookBirthProof').mockImplementationOnce(async () => {
    live = false
  })
  await expect(desktop.prepareCodexStructuredLaunch(input)).rejects.toMatchObject({
    reason: 'accountSwitchInProgress'
  })
  expect(read(source)).toBe(before)
  expect(read(config)).toContain('edited')
  live = true
  await desktop.prepareCodexStructuredLaunch(input)
  expect(read(source)).toContain('edited')
})

it.each([
  ['env', 'CODEX_ACCESS_TOKEN'],
  ['env', 'OPENAI_FEDERATION_RULE_ID'],
  ['env', 'OPENAI_IDENTITY_TOKEN_FILE'],
  ['env', 'OPENAI_IDENTITY_TOKEN_SOURCE'],
  ['env', 'OPENAI_SPIFFE_AUDIENCE'],
  ['env', 'OPENAI_SPIFFE_ID'],
  ['.env', 'CODEX_ACCESS_TOKEN=synthetic'],
  ['.env', 'export OPENAI_IDENTITY_TOKEN_FILE=synthetic'],
  ['system', 'cli_auth_credentials_store = "keyring"'],
  ['system', 'model_provider = "custom"'],
  ['config.toml', 'cli_auth_credentials_store = "auto"'],
  ['config.toml', 'cli_auth_credentials_store = "ephemeral"'],
  ['config.toml', 'model_provider = "custom"']
])('refuses outside credentials from %s (%s)', async (source, value) => {
  const { a, system, desktop } = await fixture(false)
  const launchEnv = source === 'env' ? { [value]: 'synthetic' } : {}
  if (source !== 'env') {
    const path = source === 'system' ? join(system, 'config.toml') : join(a, source)
    writeFileSync(path, value)
  }
  await expect(
    desktop.prepareCodexStructuredLaunch({ launchEnv, targetAccount: target(aId) })
  ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
})

it('leaves hooks alone when the start expires in the trust queue', async () => {
  const { a, system, desktop } = await fixture(false)
  const lookup = await import('../../../codex/trust/hooks/codex-hook-hash-lookup')
  vi.spyOn(lookup, 'resolveCodexHookAnswerForLaunch').mockResolvedValue({
    kind: 'pending',
    failure: 'unknown'
  })
  vi.spyOn(lookup, 'readKnownCodexHookAnswer').mockReturnValue(null)
  const queue = await import('../../../codex/trust/hooks/codex-hook-trust-queue')
  const enqueue = queue.runExclusivelyForRuntimeAndSystemTrustConfig
  let live = true
  vi.spyOn(queue, 'runExclusivelyForRuntimeAndSystemTrustConfig').mockImplementation((home, run) =>
    enqueue(home, async () => {
      live = false
      return run()
    })
  )
  const hooks = join(a, 'hooks.json')
  writeFileSync(hooks, '{}')
  writeFileSync(
    join(system, 'hooks.json'),
    JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo new' }] }] } })
  )
  await expect(
    desktop.prepareCodexStructuredLaunch({
      launchEnv: {},
      targetAccount: { accountId: aId, current: () => live }
    })
  ).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
  expect(read(hooks)).toBe('{}')
})

it('lets an ordinary launch finish when a named chat cancels their shared history pass', async () => {
  const { a, store, desktop } = await fixture(false)
  store.updateSettings({
    activeCodexManagedAccountId: aId,
    activeCodexManagedAccountIdsByRuntime: { host: aId, wsl: {} }
  })
  const { CodexAccountCopiesCleanupRun } =
    await import('../../../codex/history/shared-store/codex-account-copies-cleanup-run')
  const { CodexHistoryPassRequests } =
    await import('../../../codex/history/shared-store/codex-history-pass-queue')
  const waiting = Promise.withResolvers<void>()
  const joined = Promise.withResolvers<void>()
  vi.spyOn(CodexAccountCopiesCleanupRun.prototype, 'stop').mockImplementationOnce(() => {
    waiting.resolve()
    return joined.promise
  })
  let live = true
  const named = desktop.prepareCodexStructuredLaunch({
    launchEnv: {},
    targetAccount: { accountId: aId, current: () => live }
  })
  await waiting.promise
  const queue = CodexHistoryPassRequests.prototype
  const request = queue.request
  vi.spyOn(queue, 'request').mockImplementationOnce(function (this: typeof queue, ...args) {
    const pass = request.apply(this, args)
    live = false
    joined.resolve()
    return pass
  })
  const ordinary = desktop.prepareCodexStructuredLaunch({ launchEnv: {} })
  await Promise.all([
    expect(named).rejects.toMatchObject({ reason: 'accountSwitchInProgress' }),
    expect(ordinary).resolves.toBe(a)
  ])
})
