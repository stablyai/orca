import { OrcaRuntimeWithStructuredSessionAccountHome as AccountRuntime } from '../../../runtime/session-tabs/chat/structured-session-account-home'
import { syncSystemCodexResourcesIntoManagedHome } from '../../configuration/homes/codex-home-paths'
import { codexReplayAccount } from './codex-structured-launch-account'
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

let root: string
afterEach(async () => {
  vi.unstubAllEnvs()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})
it.each(['rules', 'reauth'])('fences replay before home writes: %s', async (mode) => {
  root = await mkdtemp(join(tmpdir(), 'codex-replay-fence-'))
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'orca'))
  const from = join(root, 'orca', 'codex-runtime-home', 'home')
  const to = join(root, 'account-b')
  const thread = '01a1873b-dd61-7641-926c-60dddd810887'
  const dated = join('sessions', '2026', '12', '21')
  const rollout = join(dated, `rollout-2026-12-21T00-00-00-${thread}.jsonl`)
  const contents = `{"type":"session_meta","payload":{"id":"${thread}"}}\n`
  await mkdir(dirname(join(from, rollout)), { recursive: true })
  await writeFile(join(from, rollout), contents)
  await writeFile(join(from, 'auth.json'), 'synthetic-a')
  const home = (path: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path)
  const base = agentSessionRecordFixture()
  const record = {
    ...base,
    provider: 'codex',
    launchDirectory: root,
    accountHome: home(from),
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
  const untouched = 'model = "synthetic-b"\n'
  await writeFile(join(to, 'config.toml'), untouched)
  const runtime = {
    accounts: { prepareHostAgentLaunch: async () => {} },
    requireStore: () => ({ getSettings: () => ({ agentWorkspaceTrustEnabled: true }) }),
    structuredAgentLaunchEnv: () => ({}),
    prepareCodexStructuredLaunchFn: ({ assertHome }: { assertHome?: (path: string) => void }) => {
      assertHome?.(selected)
      syncSystemCodexResourcesIntoManagedHome(selected)
      syncSystemConfigIntoManagedCodexHome({
        runtimeHomePath: selected,
        systemHomePath: systemHome
      })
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
      resolveAgentEnvironment: async () => ({})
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
  const launch = (accountFence?: ReturnType<typeof codexReplayAccount>) =>
    prepareLaunch(resolve, { ...input, accountFence }, undefined)
  await mkdir(join(systemHome, 'rules'), { recursive: true })
  await mkdir(join(from, 'rules'), { recursive: true })
  await writeFile(join(systemHome, 'rules', 'global.rules'), 'synthetic-old')
  await writeFile(join(systemHome, 'rules', 'obsolete.rules'), 'synthetic-obsolete')
  await writeFile(join(from, 'rules', 'default.rules'), 'synthetic-local')
  expect((await launch()).codexHome).toBe(from)
  const fence = codexReplayAccount({ codexHome: from })
  await writeFile(join(systemHome, 'rules', 'global.rules'), 'synthetic-new')
  await rm(join(systemHome, 'rules', 'obsolete.rules'))
  await writeFile(join(systemHome, 'config.toml'), 'model = "synthetic-updated"\n')
  advanceCodexAuthEpochForHome(to)
  expect((await launch(fence)).codexHome).toBe(from)
  expect(await readFile(join(from, 'config.toml'), 'utf8')).toContain('synthetic-updated')
  if (mode === 'rules') {
    expect(await readFile(join(from, 'rules', '_orca-global-global.rules'), 'utf8')).toBe(
      'synthetic-new'
    )
  }
  expect(await readFile(join(from, 'rules', 'default.rules'), 'utf8')).toBe('synthetic-local')
  if (mode === 'rules') {
    expect(await readdir(join(from, 'rules'))).toEqual([
      '_orca-global-global.rules',
      'default.rules'
    ])
  }
  expect(await readFile(join(from, 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
  if (mode === 'reauth') {
    advanceCodexAuthEpochForHome(from)
    await expect(launch(fence)).rejects.toSatisfy(isLaunchAccountFenced)
  }
  selected = to
  await expect(launch(fence)).rejects.toSatisfy(isLaunchAccountFenced)
  expect(await readFile(join(from, rollout), 'utf8')).toBe(contents)
  expect(await readFile(join(to, 'config.toml'), 'utf8')).toBe(untouched)
  expect(await readdir(to)).toEqual(['config.toml'])
  await launch()
  expect(await readFile(join(to, rollout), 'utf8')).toBe(contents)
  expect(await readFile(join(to, 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
})
