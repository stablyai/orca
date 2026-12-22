import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import type * as AppEnvironment from '../../../../shared/app-lifecycle/app-environment'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { agyTerminalIsForeign } from '../../../antigravity/agy-terminal-authority'
import { createRuntimePtySpawnState } from '../runtime/spawn-state'
import { createPtyIpcSpawnState } from '../ipc/spawn-state'
import { buildRuntimePtySpawnOptions } from '../runtime/spawn-options'
import { buildPtyIpcSpawnOptions } from '../ipc/spawn-options'
import { makeRuntimePtySpawnTestDeps } from '../runtime/spawn-preflight-test-deps-fixture'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  antigravityProfileDir
} from '../../../antigravity/profiles/antigravity-profile-paths'
import * as gate from '../../../../shared/shell/launch/agents/agy-shell-function'
import { createPersistedPaneAccountOps } from '../../../runtime/terminal/identity/terminal-pane-account-match'
import {
  flushTerminalPaneAccounts,
  peekTerminalPaneAccount,
  recordTerminalPaneAccount,
  resetTerminalPaneAccountRegistryForTests,
  warmTerminalPaneAccounts
} from '../../../runtime/terminal/identity/terminal-pane-account-registry'
import { createClaudeAutomaticTerminalAdapter } from '../../../runtime/session-lifecycle/projection/automatic-terminal-adapters'
import { AutomaticPaneMover } from '../../../runtime/session-lifecycle/projection/automatic-pane-move'
import { TerminalUsageLimit } from '../../../runtime/terminal/recovery/terminal-usage-limit'
import {
  makeMockRuntime,
  makePty,
  makeRow,
  movedToDone,
  NOW,
  PANE_KEY,
  PTY_ID
} from '../../../runtime/terminal/recovery/terminal-usage-limit.test-fixture'
import { grantCodexProjectTrust } from '../../../codex/trust/project-trust/codex-project-trust-transaction'
import { publishSpawnAccount } from './spawn-account'

let dir: string
vi.mock('../../../../shared/app-lifecycle/app-environment', async (importOriginal) => ({
  ...(await importOriginal<typeof AppEnvironment>()),
  getAppEnvironment: () => ({ getPath: () => dir })
}))
vi.mock('../../../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => dir,
  getLocalCodexTrustConfigFiles: () => [join(dir, 'config.toml')]
}))
vi.mock('../../../codex/trust/project-trust/codex-project-trust-worker-client', () => ({
  grantCodexProjectTrustOffMain: async (files: string[], ws: string) =>
    grantCodexProjectTrust(files, ws, join(dir, 'ledger'))
}))
vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => dir
}))
vi.mock('../../../antigravity/profiles/agy-headless-launch', () => ({
  appAgyLauncher: () => process.execPath
}))
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-spawn-account-'))
})
afterEach(async () => {
  await flushTerminalPaneAccounts()
  resetTerminalPaneAccountRegistryForTests()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const route = { selectionKey: 'host', accountId: 'codex-a' }
function spawn(launchAgent: 'claude' | 'codex' | 'antigravity' | undefined, restored: boolean) {
  return {
    args: {
      cols: 80,
      rows: 24,
      launchAgent,
      resumeProviderSession:
        restored && launchAgent
          ? {
              key:
                launchAgent === 'antigravity'
                  ? ('conversation_id' as const)
                  : ('session_id' as const),
              id: 'sess-1'
            }
          : undefined
    },
    deps: { sendPtySpawnedToRenderer: () => {} },
    result: { id: PTY_ID, incarnationId: 'new' },
    stablePaneOwner: null,
    launchCommand: launchAgent === 'antigravity' ? 'agy' : launchAgent,
    antigravityLaunchAccountId: launchAgent === 'antigravity' ? 'agy-a' : undefined,
    antigravityLaunchSelectionRevision: AGY_HOST_SELECTION.selectionRevision()
  }
}

it.each([false, true])(
  'binds only the launched provider across restart (resume %s)',
  async (restored) => {
    for (const agent of ['codex', 'antigravity', 'claude', undefined] as const) {
      recordTerminalPaneAccount(PTY_ID, {
        provider: 'codex',
        paneKey: PANE_KEY,
        incarnationId: 'old',
        accountId: 'old',
        sessionId: 'wrong'
      })
      const state = spawn(agent, restored)
      publishSpawnAccount(state, PANE_KEY, false, route, 'abc')
      const expected =
        agent === 'codex' || agent === 'antigravity'
          ? {
              provider: agent,
              paneKey: PANE_KEY,
              incarnationId: 'new',
              accountId: agent === 'codex' ? 'codex-a' : 'agy-a',
              launchTokenHash: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
              ...(restored ? { sessionId: 'sess-1' } : {})
            }
          : null
      expect(peekTerminalPaneAccount(PTY_ID)).toEqual(expected)
      await flushTerminalPaneAccounts()
      resetTerminalPaneAccountRegistryForTests()
      await warmTerminalPaneAccounts()
      publishSpawnAccount(
        { ...state, result: { ...state.result, isReattach: true } },
        PANE_KEY,
        false,
        { ...route, accountId: 'changed' }
      )
      expect(peekTerminalPaneAccount(PTY_ID)).toEqual(expected)
    }
  }
)

it('excludes dropped and foreign resume IDs and suppressed commands', () => {
  publishSpawnAccount(spawn('codex', true), PANE_KEY, true, route)
  expect(peekTerminalPaneAccount(PTY_ID)?.sessionId).toBeUndefined()
  publishSpawnAccount({ ...spawn('claude', true), launchCommand: 'codex' }, PANE_KEY, false, route)
  expect(peekTerminalPaneAccount(PTY_ID)?.sessionId).toBeUndefined()
  publishSpawnAccount({ ...spawn('codex', true), launchCommand: undefined }, PANE_KEY, false, route)
  expect(peekTerminalPaneAccount(PTY_ID)).toBeNull()
})

it.each([false, true])('moves a limited Claude pane (persisted %s)', async (persisted) => {
  publishSpawnAccount(spawn('claude', true), PANE_KEY, false, route)
  const pty = { ...makePty(), incarnationId: 'new' }
  const session = {
    key: 'session_id' as const,
    id: 'sess-1',
    transcriptPath: persisted ? undefined : '/tmp/a/projects/x/sess-1.jsonl'
  }
  if (persisted) {
    recordTerminalPaneAccount(PTY_ID, {
      provider: 'claude',
      paneKey: PANE_KEY,
      incarnationId: 'new',
      accountId: 'a'
    })
    await flushTerminalPaneAccounts()
    resetTerminalPaneAccountRegistryForTests()
  }
  const ptys = new Map([[PTY_ID, pty]])
  let activeAccountId = 'a'
  const row = makeRow({ providerSession: session })
  const tokenHash = 'launch-b'
  const terminal = createClaudeAutomaticTerminalAdapter(
    makeMockRuntime(pty, {
      ptysById: ptys,
      persistedPaneAccounts: createPersistedPaneAccountOps(ptys, () => ({ paneKey: PANE_KEY }), {
        getHydratedLaunchTokenHashForPaneKey: () => tokenHash
      }),
      accounts: {
        getClaudeAccountsSnapshot: () => ({
          activeAccountId,
          accounts: [
            {
              id: 'a',
              home: '/tmp/a',
              email: 'a@example.test',
              authMethod: 'unknown',
              createdAt: 1,
              updatedAt: 1,
              lastAuthenticatedAt: 1
            }
          ]
        })
      },
      getClaudeSelectionEpoch: () => (activeAccountId === 'a' ? 1 : 2),
      getPtyRecordForPaneKey: () => [...ptys.values()][0],
      claudePaneOf: (current) => ({ pty: current, session }),
      listClaudePanes: () => [...ptys.values()].map((current) => ({ pty: current, session })),
      getAgentStatusRowsForPane: () => [row]
    })
  )
  terminal.paneStillMoves = () => true
  const moves: unknown[] = []
  const mover = new AutomaticPaneMover({
    isSwitchingEnabled: () => true,
    continuesAfterUsageLimit: () => true,
    phaseOf: () => 'done',
    restartRefusalBeforeStop: () => null,
    restartAgentPaneInPlace: async (id, s) => {
      moves.push([id, s.providerSession?.id, activeAccountId, s.followupPrompt])
      ptys.delete(id)
      ptys.set('next', { ...makePty('next'), incarnationId: 'next' })
      return { ok: true, ptyId: 'next', followupAccepted: Promise.resolve(true) }
    }
  })
  const trigger = new TerminalUsageLimit({
    isSwitchingEnabled: () => true,
    paneMover: () => mover,
    phaseOf: () => 'done',
    now: () => NOW,
    hostLaunchHome: async () => ({ variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/a' }),
    readHookRow: () => row,
    readCooldowns: () => undefined,
    adapters: () =>
      new Map([
        [
          'claude',
          {
            provider: 'claude',
            label: 'Claude',
            after: () => 0,
            idle: () => true,
            stateKey: () => 'key',
            terminal,
            switch: async ({ cuts }) => {
              activeAccountId = 'b'
              return { ...cuts[0], movedTo: 'Account B' }
            }
          }
        ]
      ])
  })
  trigger.observe(movedToDone())
  expect(await trigger.awaitLimitSwitch(PANE_KEY, NOW - 1000)).toEqual({
    outcome: 'moved',
    continued: true
  })
  expect(moves).toEqual([[PTY_ID, 'sess-1', 'b', NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE]])
  expect(peekTerminalPaneAccount('next')).toMatchObject({
    provider: 'claude',
    accountId: 'b',
    launchTokenHash: 'launch-b',
    sessionId: 'sess-1'
  })
})

const config = (pin: string) => ({
  agentCommand: 'agy',
  agentArgs: '',
  agentEnv: { ORCA_AGY_PIN: pin }
})

it('uses the effective IPC pin despite foreign HOME, ADC and a competing launch plan', async () => {
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.stubEnv('HOME', dir)
  const ws = join(dir, 'workspace')
  mkdirSync(ws)
  const profile = antigravityProfileDir(dir, 'acct-b')
  const app = join(profile, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)
  mkdirSync(app, { recursive: true, mode: 0o700 })
  const account = {
    id: 'acct-b',
    email: 'b@example.test',
    subject: 'sub-b',
    authMethod: 'oauth-personal',
    needsReauth: false,
    createdAt: 1,
    updatedAt: 1
  }
  const data = JSON.stringify({ revision: '1', selectedAccountId: null, accounts: [account] })
  writeFileSync(join(dir, 'antigravity-profiles', '.accounts.json'), data, { mode: 0o600 })
  const deps = {
    ...makeRuntimePtySpawnTestDeps(),
    getSettings: () => ({ ...getDefaultSettings(dir), agentWorkspaceTrustEnabled: true }),
    transitionSpawnHiddenRendererPtyDeliveryState: () => {},
    syncPtyBackgroundedDelivery: () => {},
    stopReplacedPty: async () => {}
  }
  const ctx = createPtyIpcSpawnState(deps, {
    cols: 80,
    rows: 24,
    launchAgent: 'codex',
    command: 'agy',
    worktreeId: `repo::${ws}`,
    launchConfig: config('default')
  })
  writeFileSync(join(dir, 'config.toml'), '')
  ctx.launchCommand = 'agy'
  ctx.isDaemonHostSpawn = true
  await buildPtyIpcSpawnOptions(ctx, () => {})
  ctx.finishTerminalInstall()
  expect(readFileSync(join(dir, 'config.toml'), 'utf8')).toBe('')
  const external = join(dir, '.gemini', 'antigravity-cli', 'settings.json')
  const original = readFileSync(external, 'utf8')
  expect(JSON.parse(original).trustedWorkspaces).toEqual([ws])
  ctx.effectiveLaunchConfig = config('id:acct-b')
  ctx.launchCommand = 'agy'
  ctx.env = { ORCA_PANE_KEY: PANE_KEY, HOME: join(dir, 'other'), AGY_ADC_AUTH: '1' }
  await buildPtyIpcSpawnOptions(ctx, () => {})
  ctx.finishTerminalInstall()
  expect(ctx.launchCommand).toContain('id:acct-b')
  expect(ctx.antigravityLaunchAccountId).toBe('acct-b')
  expect(await agyTerminalIsForeign(PANE_KEY)).toBe(false)
  const settings = JSON.parse(readFileSync(join(app, 'settings.json'), 'utf8'))
  expect(settings.trustedWorkspaces).toEqual([ws])
  expect(readFileSync(external, 'utf8')).toBe(original)
})

it('restores only the matching managed incarnation after a competing plan', async () => {
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const noted: string[] = []
  const state = {
    ...spawn('codex', false),
    launchCommand: '"$ORCA_AGY_LAUNCHER" __agy-profile id:b',
    antigravityLaunchAccountId: 'b',
    deps: {
      sendPtySpawnedToRenderer: () => {},
      runtime: { noteAntigravityTerminalLaunched: (_: string, id: string) => noted.push(id) }
    }
  }
  publishSpawnAccount(state, PANE_KEY, false, route)
  await flushTerminalPaneAccounts()
  resetTerminalPaneAccountRegistryForTests()
  await warmTerminalPaneAccounts()
  expect(peekTerminalPaneAccount(PTY_ID)).toMatchObject({ provider: 'antigravity', accountId: 'b' })
  for (const incarnationId of ['other', 'new']) {
    const result = { id: PTY_ID, isReattach: true, incarnationId }
    const reattach = { ...state, result, antigravityLaunchAccountId: 'c' }
    publishSpawnAccount(reattach, PANE_KEY, false, route)
  }
  expect(noted).toEqual(['b', 'b'])
})

it.skipIf(process.platform === 'win32')(
  'runtime attributes only interactive launches on the effective host login',
  async () => {
    vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
    vi.stubEnv('HOME', dir)
    vi.stubEnv('AGY_ADC_AUTH', '')
    const run = async (command: string, adc = '') => {
      const ctx = createRuntimePtySpawnState(makeRuntimePtySpawnTestDeps(), {
        cols: 80,
        rows: 24,
        command,
        launchAgent: 'codex',
        launchConfig: config('default')
      })
      ctx.launchCommand = command
      ctx.isDaemonHostSpawn = true
      ctx.env = { AGY_ADC_AUTH: adc, ORCA_PANE_KEY: PANE_KEY }
      await buildRuntimePtySpawnOptions(ctx)
      ctx.finishTerminalInstall()
      expect(ctx.launchCommand).toContain('__agy-profile default')
      expect(ctx.env?.AGY_ADC_AUTH).toBe(adc)
      const state = { ...ctx, result: { id: PTY_ID, incarnationId: 'new' } }
      publishSpawnAccount(spawn('codex', false), PANE_KEY, false, route)
      publishSpawnAccount(state, PANE_KEY, false, route)
      return peekTerminalPaneAccount(PTY_ID)
    }
    for (const command of [
      'agy -p hi',
      'agy --print hi',
      'agy usage',
      'AGY_ADC_AUTH=1 agy',
      'HOME=/other agy',
      'env -i agy',
      'HOME=$OTHER agy',
      'DBUS_SESSION_BUS_ADDRESS=unix:path=/other agy'
    ]) {
      expect(await run(command), command).toBeNull()
    }
    const login = { provider: 'antigravity', accountId: null }
    expect(await run('agy --prompt-interactive usage')).toMatchObject(login)
    expect(await run('agy -- -p')).toMatchObject(login)
    expect(await run('env -u AGY_ADC_AUTH agy', '1')).toMatchObject(login)
    expect(await run('agy', '1')).toBeNull()
  }
)
