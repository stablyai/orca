import { OrcaRuntimeWithStructuredSessionAccountHome as AccountRuntime } from '../../../runtime/session-tabs/chat/structured-session-account-home'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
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
import { prepareCodexConnectionLaunch } from '../acquisition/codex-structured-connection-opener'
import { CODEX_STRUCTURED_AGENT } from './codex-structured-agent-definition'
import { codexStructuredLaunchPart } from './codex-structured-launch-resolution'

let root: string

afterEach(async () => {
  vi.unstubAllEnvs()
  if (root) {
    await rm(root, { recursive: true, force: true })
  }
})

it('fences replay before config, trust and history writes', async () => {
  root = await mkdtemp(join(tmpdir(), 'codex-replay-fence-'))
  vi.stubEnv('HOME', join(root, 'home'))
  vi.stubEnv('USERPROFILE', join(root, 'home'))
  vi.stubEnv('CODEX_HOME', '')
  vi.stubEnv('ORCA_USER_DATA_PATH', join(root, 'orca'))
  const from = join(root, 'account-a')
  const to = join(root, 'account-b')
  const thread = '01a1873b-dd61-7641-926c-60dddd810887'
  const rollout = join(
    'sessions',
    '2026',
    '12',
    '21',
    `rollout-2026-12-21T00-00-00-${thread}.jsonl`
  )
  const contents = `{"type":"session_meta","payload":{"id":"${thread}"}}\n`
  await mkdir(dirname(join(from, rollout)), { recursive: true })
  await writeFile(join(from, rollout), contents)
  const home = (path: string) => agentSessionAccountHome(CODEX_STRUCTURED_AGENT, path)
  const record = {
    ...agentSessionRecordFixture(),
    provider: 'codex',
    launchDirectory: root,
    accountHome: home(from),
    providerHandleChain: [
      { ...agentSessionRecordFixture().providerHandleChain[0], handle: codexProviderHandle(thread) }
    ]
  }
  const identity = {
    sessionId: record.sessionId,
    workspaceId: record.location.workspaceId,
    hostId: 'local',
    agent: 'codex',
    providerHandle: codexProviderHandle(thread)
  }
  let selected = from
  const systemHome = join(root, 'home', '.codex')
  await mkdir(systemHome, { recursive: true })
  await writeFile(join(systemHome, 'config.toml'), 'model = "synthetic-system"\n')
  await mkdir(to, { recursive: true })
  const untouched = 'model = "synthetic-b"\n'
  await writeFile(join(to, 'config.toml'), untouched)
  const metadata = structuredAgentRuntimeMetadata('codex')!
  const runtime = {
    accounts: { prepareHostAgentLaunch: async () => {} },
    requireStore: () => ({ getSettings: () => ({}) }),
    structuredAgentLaunchEnv: () => ({}),
    structuredAgentAccountHomeResolver:
      (_agent: string, _worktree: string, purpose: 'launch' | 'identity') => async () =>
        metadata.resolveAccountHome(
          { purpose, launchEnv: {}, location: record.location, workspacePath: async () => root },
          {
            prepareCodexLaunchHome: () => {
              syncSystemConfigIntoManagedCodexHome({
                runtimeHomePath: selected,
                systemHomePath: systemHome
              })
              return selected
            },
            readCodexLaunchHome: () => selected,
            getClaudeConfigDirectory: () => null,
            stateDirectory: root,
            hostLaunchEnvironment: async () => ({}),
            launchArgs: () => [],
            hostSettings: () => ({}),
            workspaceTrustSettings: () => ({ agentWorkspaceTrustEnabled: true }),
            workspaceTrustRepoDecision: () => 'pre-trust'
          }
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
  const input = {
    identity,
    fence: record.lease.runtimeFence,
    spawnToken: 'synthetic-reservation'
  }
  const launch = (accountFence?: typeof record.accountHome) =>
    prepareCodexConnectionLaunch(
      resolve,
      { ...input, ...(accountFence ? { accountFence } : {}) },
      undefined
    )
  expect((await launch()).codexHome).toBe(from)
  expect(await readFile(join(from, 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
  expect((await launch(home(from))).codexHome).toBe(from)
  selected = to
  const refusal = await launch(home(from)).then(
    () => null,
    (error: unknown) => error
  )
  expect(isLaunchAccountFenced(refusal)).toBe(true)
  await expect(readFile(join(to, rollout), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(from, rollout), 'utf8')).toBe(contents)
  expect(await readFile(join(to, 'config.toml'), 'utf8')).toBe(untouched)
  expect(await readdir(to)).toEqual(['config.toml'])
  await launch()
  expect(await readFile(join(to, rollout), 'utf8')).toBe(contents)
  expect(await readFile(join(to, 'config.toml'), 'utf8')).toContain('trust_level = "trusted"')
})
