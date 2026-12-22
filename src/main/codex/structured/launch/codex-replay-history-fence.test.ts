import * as rollouts from '../../history/rollouts/codex-store-rollout'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { OrcaRuntimeWithStructuredSessionAccountHome as AccountRuntime } from '../../../runtime/session-tabs/chat/structured-session-account-home'
import { syncSystemCodexResourcesIntoManagedHome } from '../../configuration/homes/codex-home-paths'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth,
  createStore
} from '../../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { createSettings } from '../../../codex-accounts/runtime-home/runtime-home-settings-test-fixtures'
import type { Store } from '../../../persistence/loading-store/store'
import type { RuntimeConstructionDependencies } from '../../../runtime/construction/runtime-construction-dependencies'
import { CodexRuntimeHomeService } from '../../../codex-accounts/runtime-home-service'
import { createCodexRuntimeHomeLaunchPreparation } from '../../configuration/homes/codex-runtime-home-launch-preparation'
import { codexReplayAccount, codexRunAccount } from './codex-structured-launch-account'
import { advanceCodexAuthEpochForHome } from './codex-auth-epoch'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { codexProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRecordFixture } from '../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { composeStructuredLaunch } from '../../../runtime/agent-session/launch/structured-agent-launch-composition'
import { isLaunchAccountFenced } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { prepareCodexConnectionLaunch as prepareLaunch } from '../acquisition/codex-structured-connection-opener'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexStructuredLaunchPart } from './codex-structured-launch-resolution'

// Run hook effects under the fixture's homedir instead of the worker's inherited home.
vi.mock('../../trust/project-trust/codex-project-trust-worker-spawn', async () => ({
  spawnCodexProjectTrustWorker: (
    await import('../../trust/project-trust/codex-project-trust-worker.test-fixture')
  ).codexProjectTrustTestWorker.factory
}))

let root: string
afterEach(async () => {
  vi.unstubAllEnvs()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})
it.each(['rules', 'reauth', 'named'])('fences replay before home writes: %s', async (mode) => {
  root = await mkdtemp(join(tmpdir(), 'codex-replay-fence-'))
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('OPENAI_') || key.startsWith('CODEX_')) {
      vi.stubEnv(key, undefined)
    }
  }
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'orca'))
  installFakeAppEnvironment({ getPath: () => join(root, 'orca') })
  const managed = (id: string) =>
    createManagedAuth(
      join(root, 'orca'),
      id,
      createCodexAuthJson(`${id}@synthetic.test`, id, 'synthetic')
    )
  const from = mode === 'named' ? managed('A') : join(root, 'orca', 'codex-runtime-home', 'home')
  const to = join(root, 'account-b')
  const thread = '01a1873b-dd61-7641-926c-60dddd810887'
  const dated = join('sessions', '2026', '12', '21')
  const rollout = join(dated, `rollout-2026-12-21T00-00-00-${thread}.jsonl`)
  const contents = `{"type":"session_meta","payload":{"id":"${thread}"}}\n`
  await mkdir(dirname(join(from, rollout)), { recursive: true })
  await writeFile(join(from, rollout), contents)
  if (mode !== 'named') {
    await writeFile(join(from, 'auth.json'), 'synthetic-a')
  }
  const base = agentSessionRecordFixture()
  const record = {
    ...base,
    provider: 'codex',
    launchDirectory: root,
    accountHome: agentSessionAccountHome(CODEX_STRUCTURED_AGENT, from),
    providerHandleChain: [{ ...base.providerHandleChain[0], handle: codexProviderHandle(thread) }]
  }
  const input = {
    identity: {
      sessionId: record.sessionId,
      workspaceId: record.location.workspaceId,
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle(thread)
    },
    fence: record.lease.runtimeFence,
    spawnToken: 'synthetic-reservation'
  }
  let selected = from
  const systemHome = join(root, 'home', '.codex')
  await mkdir(systemHome, { recursive: true })
  await writeFile(join(systemHome, 'config.toml'), 'model = "synthetic-system"\n')
  await mkdir(to, { recursive: true })
  await writeFile(join(to, 'config.toml'), 'model = "synthetic-b"\n')
  let named: RuntimeConstructionDependencies['prepareCodexStructuredLaunch']
  const runtime = {
    accounts: { prepareHostAgentLaunch: async () => {} },
    requireStore: () => ({ getSettings: () => ({ agentWorkspaceTrustEnabled: true }) }),
    structuredAgentLaunchEnv: () =>
      mode === 'named'
        ? { HOME: dirname(systemHome), USERPROFILE: dirname(systemHome), CODEX_HOME: systemHome }
        : {},
    prepareCodexStructuredLaunchFn: async (
      input: Parameters<
        NonNullable<RuntimeConstructionDependencies['prepareCodexStructuredLaunch']>
      >[0]
    ) => {
      if (named) {
        return named(input)
      }
      const { assertHome } = input
      await assertHome?.(selected)
      syncSystemCodexResourcesIntoManagedHome(selected)
      if (!assertHome) {
        syncSystemConfigIntoManagedCodexHome({
          runtimeHomePath: selected,
          systemHomePath: systemHome
        })
      }
      return selected
    },
    resolveCodexStructuredLaunchHomeFn: () => selected,
    structuredAgentAccountHomeResolver: (...args: unknown[]) =>
      Reflect.apply(
        Reflect.get(AccountRuntime.prototype, 'structuredAgentAccountHomeResolver'),
        runtime,
        args
      )
  }

  const agentEnv: Record<string, string> = {}
  const projectEnv: Record<string, string> = {}
  const resolve = composeStructuredLaunch(
    CODEX_STRUCTURED_AGENT,
    {
      store: {
        selectWritableRecord: () => ({ kind: 'writable', record }),
        requireWritableRecord: () => record,
        pinLaunchDirectory: async () => record
      },
      resolveWorkspacePath: async () => root,
      resolveBaseEnvironment: async () => ({}),
      resolveSessionEnv: async () => projectEnv,
      resolveAgentEnvironment: async () => agentEnv
    },
    codexStructuredLaunchPart({
      resolveLaunchArgs: () => [],
      resolveCommand: () => ({ command: process.execPath, prefixArgs: [] }),
      savedSession: { hasProviderTurn: async () => true },
      prepareLaunchAccountHome: (...args) =>
        Reflect.apply(
          AccountRuntime.prototype.prepareStructuredAgentLaunchAccountHome,
          runtime,
          args
        )
    })
  )
  const launch = (accountFence?: Awaited<ReturnType<typeof codexReplayAccount>>) =>
    prepareLaunch(resolve, { ...input, accountFence }, undefined)
  if (mode === 'named') {
    const c = managed('C')
    const store = createStore(
      createSettings({
        codexShareHistoryAcrossAccounts: false,
        codexManagedAccounts: ['A', 'B', 'C'].map((id) =>
          createCodexAccountRecord(
            id,
            `${id}@synthetic.test`,
            id,
            id === 'A' ? from : id === 'C' ? c : managed('B')
          )
        ),
        activeCodexManagedAccountId: 'B',
        activeCodexManagedAccountIdsByRuntime: { host: 'B', wsl: {} }
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this service only uses settings.
    const service = new CodexRuntimeHomeService(store as unknown as Store)
    const prepare = createCodexRuntimeHomeLaunchPreparation({
      getRuntimeHome: () => service,
      getSettings: store.getSettings
    })
    named = ({ targetAccount, launchEnv, ...context }) =>
      prepare(undefined, launchEnv, { ...context, pollWindowsSandboxMarker: false }, targetAccount)
    const start = (
      accountId: string | null,
      accountFence?: Awaited<ReturnType<typeof codexReplayAccount>>
    ) =>
      prepareLaunch(
        resolve,
        { ...input, accountFence, targetAccount: { accountId, current: () => true } },
        undefined
      )
    const original = await codexReplayAccount({ codexHome: from, cwd: root })
    await expect(start('C', original)).rejects.toSatisfy(isLaunchAccountFenced)
    await expect(readFile(join(c, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
    agentEnv.CODEX_ACCESS_TOKEN = 'synthetic'
    await expect(start('C')).rejects.toSatisfy(isLaunchAccountFenced)
    await expect(readFile(join(c, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(c, 'config.toml'))).rejects.toMatchObject({ code: 'ENOENT' })
    delete agentEnv.CODEX_ACCESS_TOKEN
    vi.stubEnv('CODEX_ACCESS_TOKEN', 'inherited')
    await expect(start('C')).rejects.toSatisfy(isLaunchAccountFenced)
    vi.stubEnv('CODEX_ACCESS_TOKEN', undefined)
    projectEnv.OPENAI_SPIFFE_ID = 'synthetic'
    await expect(start('C')).rejects.toSatisfy(isLaunchAccountFenced)
    await expect(readFile(join(c, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
    delete projectEnv.OPENAI_SPIFFE_ID
    const find = rollouts.findCodexStoreRollout
    const lookup = vi
      .spyOn(rollouts, 'findCodexStoreRollout')
      .mockImplementationOnce(async (...args) => {
        const path = await find(...args)
        const other = createCodexAuthJson('other@synthetic.test', 'C', 'swap')
        await writeFile(join(c, 'auth.json'), other)
        return path
      })
    await expect(start('C')).rejects.toSatisfy(isLaunchAccountFenced)
    lookup.mockRestore()
    await expect(readFile(join(c, rollout))).rejects.toMatchObject({ code: 'ENOENT' })
    managed('C')
    const next = await start('C')
    expect(next.env?.CODEX_HOME).toBe(c)
    expect(codexRunAccount(next)).toMatchObject({
      kind: 'fresh',
      route: 'managed',
      accountId: 'C',
      accountHome: { path: c }
    })
    expect(await readFile(join(c, rollout), 'utf8')).toBe(contents)
    record.accountHome = agentSessionAccountHome(CODEX_STRUCTURED_AGENT, c)
    expect((await start('A')).env?.CODEX_HOME).toBe(from)
    expect(await readFile(join(from, rollout), 'utf8')).toBe(contents)
    await writeFile(
      join(systemHome, 'auth.json'),
      createCodexAuthJson('system@synthetic.test', 'system', 'synthetic')
    )
    const systemLaunch = await start(null)
    expect(systemLaunch.env?.CODEX_HOME).toBe(systemHome)
    expect(codexRunAccount(systemLaunch)).toMatchObject({
      kind: 'fresh',
      route: 'system',
      accountHome: { path: systemHome }
    })
    for (const [launch, id, home] of [
      [next, 'C', c],
      [systemLaunch, 'system', systemHome]
    ] as const) {
      const file = join(home, 'auth.json')
      await writeFile(file, createCodexAuthJson(`${id}@synthetic.test`, id, 'rotated'))
      await launch.checkNamed!()
      expect(codexRunAccount(launch, { launchAccount: launch.launchAccount })).toMatchObject({
        kind: 'fresh',
        accountHome: { path: home }
      })
      await writeFile(file, createCodexAuthJson('teammate@synthetic.test', id, 'replaced'))
      await expect(launch.checkNamed!()).rejects.toThrow()
      await writeFile(file, createCodexAuthJson('B@synthetic.test', 'B', 'replaced'))
      await expect(launch.checkNamed!()).rejects.toThrow()
      await rm(file)
      await expect(launch.checkNamed!()).rejects.toThrow()
    }
    expect(store.getSettings().activeCodexManagedAccountId).toBe('B')
    return
  }
  await mkdir(join(systemHome, 'rules'), { recursive: true })
  await mkdir(join(from, 'rules'), { recursive: true })
  await writeFile(join(systemHome, 'rules', 'global.rules'), 'synthetic-old')
  await writeFile(join(systemHome, 'rules', 'obsolete.rules'), 'synthetic-obsolete')
  await writeFile(join(from, 'rules', 'default.rules'), 'synthetic-local')
  expect((await launch()).codexHome).toBe(from)
  const fence = await codexReplayAccount({ codexHome: from, cwd: root })
  await writeFile(join(systemHome, 'rules', 'global.rules'), 'synthetic-new')
  await rm(join(systemHome, 'rules', 'obsolete.rules'))
  advanceCodexAuthEpochForHome(to)
  expect((await launch(fence)).codexHome).toBe(from)
  expect(await readFile(join(from, 'config.toml'), 'utf8')).toContain('synthetic-system')
  if (mode === 'rules') {
    expect(await readFile(join(from, 'rules', '_orca-global-global.rules'), 'utf8')).toBe(
      'synthetic-new'
    )
    expect(await readdir(join(from, 'rules'))).toHaveLength(2)
  }
  expect(await readFile(join(from, 'rules', 'default.rules'), 'utf8')).toBe('synthetic-local')
  expect(await readFile(join(from, 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
  if (mode === 'reauth') {
    advanceCodexAuthEpochForHome(from)
    await expect(launch(fence)).rejects.toSatisfy(isLaunchAccountFenced)
  }
  selected = to
  await expect(launch(fence)).rejects.toSatisfy(isLaunchAccountFenced)
  expect(await readFile(join(from, rollout), 'utf8')).toBe(contents)
  expect(await readFile(join(to, 'config.toml'), 'utf8')).toBe('model = "synthetic-b"\n')
  expect(await readdir(to)).toEqual(['config.toml'])
  await launch()
  expect(await readFile(join(to, rollout), 'utf8')).toBe(contents)
  expect(await readFile(join(to, 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
})
