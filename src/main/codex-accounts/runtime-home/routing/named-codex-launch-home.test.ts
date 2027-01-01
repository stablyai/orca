import { afterEach, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aId, auth, fixture, read, target } from './named-codex-launch-home.test-fixture'
import { getRuntimeCodexHomePath, testState } from '../runtime-home-service-test-harness'
import { agentSessionRecordFixture } from '../../../native-chat/testing/agent-session-record-test-fixture'
import { structuredAgentLaunchEnv } from '../../../runtime/agent-session/environment/structured-agent-launch-env'
import { partialRuntimeStore } from '../../../runtime/construction/test-context/runtime-store-partial-fixture'

it('keeps a Codex copy on the desktop mirror until a managed account is selected', async () => {
  const { desktop, store, b } = await fixture(false)
  const { StructuredAgentAccountHomes } =
    await import('../../../runtime/session-tabs/chat/structured-session-account-home')
  vi.stubEnv('CODEX_HOME', '')
  const agentCopy = 'codex.work'
  store.updateSettings({
    agentWorkspaceTrustEnabled: false,
    activeCodexManagedAccountId: null,
    activeCodexManagedAccountIdsByRuntime: { host: null, wsl: {} },
    agentCopies: [
      {
        id: agentCopy,
        name: 'Work',
        agent: 'codex',
        env: { CODEX_HOME: join(testState.fakeHomeDir, 'copy') }
      }
    ]
  })
  const runtimeStore = partialRuntimeStore({ getSettings: store.getSettings })
  const homes = new StructuredAgentAccountHomes({
    requireStore: () => runtimeStore,
    launchEnv: (agent, settings) => structuredAgentLaunchEnv(agent, settings, {}),
    resolveWorktreePath: async () => testState.fakeHomeDir,
    getAccounts: () => ({
      prepareHostAgentLaunch: async () => {},
      getClaudeConfigDirectory: () => null
    }),
    getCodexLaunchPreparer: () => desktop.prepareCodexStructuredLaunch,
    getCodexLaunchHomeReader: () => desktop.resolveCodexStructuredLaunchHome
  })
  const accountHome = { variable: 'CODEX_HOME', path: getRuntimeCodexHomePath() }
  const record = agentSessionRecordFixture({
    sessionId: 'chat',
    provider: 'codex',
    agentCopy,
    accountHome
  })
  expect(await homes.prepareForRecord(record, testState.fakeHomeDir)).toMatchObject({
    home: accountHome
  })
  expect(await homes.resolveForRecord(record)).toEqual(accountHome)
  store.updateSettings({
    activeCodexManagedAccountId: 'B',
    activeCodexManagedAccountIdsByRuntime: { host: 'B', wsl: {} }
  })
  expect(await homes.prepareForRecord(record, testState.fakeHomeDir)).toMatchObject({
    home: { variable: 'CODEX_HOME', path: b },
    route: 'managed',
    accountId: 'B'
  })
})

const hooks = vi.hoisted(
  (): {
    beforeWorker?: (kind: string) => Promise<unknown> | undefined
    afterWorker?: (kind: string) => void
    afterSkillsListed?: () => Promise<unknown>
    removalWaits?: () => void
  } => ({})
)
vi.mock(
  import('../../../codex/trust/project-trust/codex-project-trust-worker-entry'),
  async (importOriginal) => {
    const actual = await importOriginal()
    const handle: typeof actual.handleCodexProjectTrustRequest = async (request) => {
      await hooks.beforeWorker?.(request.kind)
      const response = await actual.handleCodexProjectTrustRequest(request)
      hooks.afterWorker?.(request.kind)
      return response
    }
    return { ...actual, handleCodexProjectTrustRequest: handle }
  }
)
vi.mock(
  import('../../../codex/trust/project-trust/codex-project-trust-worker-client'),
  async (importOriginal) => {
    const actual = await importOriginal()
    const endCodexHomeWrites: typeof actual.endCodexHomeWrites = (home) => {
      const ended = actual.endCodexHomeWrites(home)
      hooks.removalWaits?.()
      return ended
    }
    return { ...actual, endCodexHomeWrites }
  }
)
vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const actual = await importOriginal()
  // A recursive rm lists a folder, then deletes what it listed by path; the listing order is up to the disk.
  const rm: typeof actual.rm = async (path, options) => {
    if (hooks.afterSkillsListed && String(path).endsWith('skills')) {
      const names = await actual.readdir(path)
      await hooks.afterSkillsListed()
      await Promise.all(names.map((name) => actual.rm(join(String(path), name), options)))
    }
    await actual.rm(path, options)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards every overload unchanged.
  const readdir = (async (...args: Parameters<typeof actual.readdir>) => {
    const entries = await actual.readdir(...args)
    const isSkills = (entry: unknown): boolean =>
      typeof entry === 'object' && entry !== null && 'name' in entry && entry.name === 'skills'
    return hooks.afterSkillsListed
      ? entries.sort((x, y) => Number(isSkills(y)) - Number(isSkills(x)))
      : entries
  }) as typeof actual.readdir
  return { ...actual, default: { ...actual, readdir, rm }, readdir, rm }
})
afterEach(() => {
  delete hooks.beforeWorker
  delete hooks.afterWorker
  delete hooks.afterSkillsListed
  delete hooks.removalWaits
})
// Imported late: the fixture resets modules, and the removal must share the launch's worker queue.
async function removeHome(home: string, id: string): Promise<void> {
  const { CodexManagedHomeLifecycle } =
    await import('../../managed-homes/codex-managed-home-lifecycle')
  const { CodexManagedHomePath } = await import('../../managed-homes/codex-managed-home-path')
  await new CodexManagedHomeLifecycle(new CodexManagedHomePath()).safeRemove(home, id)
}

/** Removes the account while the launch's worker request runs: beside it, or after it if the removal waits. */
async function removeDuring(
  kind: string,
  home: string,
  id: string,
  store: Awaited<ReturnType<typeof fixture>>['store']
): Promise<void> {
  const running = Promise.withResolvers<void>()
  const mayFinish = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  hooks.beforeWorker = (current) => {
    if (current !== kind) {
      return undefined
    }
    hooks.beforeWorker = undefined
    running.resolve()
    return mayFinish.promise
  }
  hooks.removalWaits = mayFinish.resolve
  hooks.afterWorker = (current) => current === kind && finished.resolve()
  if (kind === 'mirrorResources') {
    hooks.afterSkillsListed = () => {
      mayFinish.resolve()
      return finished.promise
    }
  }
  await running.promise
  const { codexManagedAccounts } = store.getSettings()
  store.updateSettings({
    codexManagedAccounts: codexManagedAccounts.filter((row) => row.id !== id)
  })
  await removeHome(home, id)
  mayFinish.resolve()
}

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

it('keeps the personal skills when an account is removed while a launch links them', async () => {
  const { a, system, desktop, store } = await fixture(false)
  const skill = join(system, 'skills', 'mine', 'SKILL.md')
  for (const path of [skill, join(a, 'skills', 'mine', 'SKILL.md')]) {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, 'synthetic skill')
  }
  mkdirSync(join(a, '.orca-resource-copies'), { recursive: true })
  writeFileSync(
    join(a, '.orca-resource-copies', 'skills.json'),
    JSON.stringify({ sourcePath: join(system, 'skills') })
  )
  const removal = removeDuring('mirrorResources', a, aId, store)
  const launch = desktop.prepareCodexStructuredLaunch({ launchEnv: {}, targetAccount: target(aId) })
  await expect(launch).rejects.toMatchObject({ reason: 'accountSwitchInProgress' })
  await removal
  expect(read(skill)).toBe('synthetic skill')
  expect(existsSync(a)).toBe(false)
})

it('does not leave a removed account home behind for the launch that was using it', async () => {
  const { b, desktop, store } = await fixture(false)
  const removal = removeDuring('hookPass', b, 'B', store)
  await desktop.prepareCodexStructuredLaunch({ launchEnv: {} }).catch(() => {})
  await removal
  expect(existsSync(b)).toBe(false)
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
