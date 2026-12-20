import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { prepareAntigravityAccountForSpawnOptions } from '../../../antigravity/native-account-launch'
import {
  ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME,
  antigravityProfileDir
} from '../../../antigravity/profiles/antigravity-profile-paths'
import type * as AgyShell from '../../../../shared/shell/launch/agents/agy-shell-function'
import { assemblePtySpawnLaunchOptions } from './spawn-options-assembly'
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
import { publishSpawnAccount } from './spawn-account'

let dir: string
let isolatedAgy = false
vi.mock('../../../codex/configuration/homes/codex-home-paths', () => ({
  getOrcaUserDataPath: () => dir
}))
vi.mock('../../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => dir
}))
vi.mock('../../../antigravity/profiles/agy-headless-launch', () => ({
  appAgyLauncher: () => process.execPath
}))
vi.mock('../../../../shared/shell/launch/agents/agy-shell-function', async (importOriginal) => {
  const actual = await importOriginal<typeof AgyShell>()
  return { ...actual, agyProfileRoutingEnabled: () => isolatedAgy }
})
beforeEach(() => {
  isolatedAgy = false
  dir = mkdtempSync(join(tmpdir(), 'orca-spawn-account-'))
})
afterEach(async () => {
  await flushTerminalPaneAccounts()
  resetTerminalPaneAccountRegistryForTests()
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

function seedManagedProfiles(root: string, ids: readonly string[], selectedAccountId: string) {
  const profilesRoot = join(root, 'antigravity-profiles')
  const accounts = ids.map((id) => {
    const p = antigravityProfileDir(root, id)
    const app = join(p, ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME)
    mkdirSync(app, { recursive: true, mode: 0o700 })
    for (const d of [profilesRoot, p, app]) {
      chmodSync(d, 0o700)
    }
    return {
      id,
      email: `${id}@example.test`,
      subject: `sub-${id}`,
      authMethod: 'oauth-personal',
      needsReauth: false,
      createdAt: 1,
      updatedAt: 1
    }
  })
  const payload = JSON.stringify({ revision: '1', selectedAccountId, accounts })
  writeFileSync(join(profilesRoot, '.accounts.json'), payload, { mode: 0o600 })
}

it('attributes isolated managed pins through assembly, trust, selection changes, and default/foreign routes', async () => {
  isolatedAgy = true
  seedManagedProfiles(dir, ['acct-a', 'acct-b', 'acct-c'], 'acct-a')
  const ws = join(dir, 'workspace')
  mkdirSync(ws, { recursive: true })
  const cfg = { agentCommand: 'agy', agentArgs: '', agentEnv: { ORCA_AGY_PIN: 'id:acct-b' } }
  const runAsm = (command: string, launchConfig?: typeof cfg) =>
    assemblePtySpawnLaunchOptions({
      args: {
        cols: 80,
        rows: 24,
        launchAgent: 'antigravity',
        command,
        worktreeId: 'folder:w1',
        env: { AGY_ADC_AUTH: '1' },
        launchConfig
      },
      env: { AGY_ADC_AUTH: '1' },
      envToDelete: [],
      launchCommand: command,
      launchConfig,
      cwd: ws,
      isDaemonHostSpawn: false,
      preAdoptedStablePane: false,
      isNewSession: true,
      codexRuntime: 'host',
      expectedWslDistro: null,
      requestedAgentTeamsPath: undefined,
      selectedCodexHomePath: null,
      shellOverride: '/bin/sh',
      paneKey: PANE_KEY,
      sessionId: 'sess-iso',
      spawnIntent: undefined,
      getSettings: () => ({ agentWorkspaceTrustEnabled: true }),
      store: { getFolderWorkspace: (id) => (id === 'w1' ? { folderPath: ws } : undefined) },
      claudeAuth: null
    })
  const prep = async (
    over: Partial<Parameters<typeof prepareAntigravityAccountForSpawnOptions>[0]>
  ) => {
    let out: { accountId?: string; revision?: number } = {}
    await prepareAntigravityAccountForSpawnOptions({
      launchAgent: 'antigravity',
      command: 'agy',
      connectionId: null,
      isWsl: false,
      env: {},
      envToDelete: [],
      isDaemonHostSpawn: false,
      spawnOptions: {},
      onAccountPrepared: (accountId, revision) => {
        out = { accountId, revision }
      },
      ...over
    })
    return out
  }
  const noted: unknown[] = []
  const deps = {
    sendPtySpawnedToRenderer: () => {},
    runtime: {
      noteAntigravityTerminalLaunched: (...a: [string, string, string | null]) => void noted.push(a)
    }
  }
  const pub = (over: Partial<Parameters<typeof publishSpawnAccount>[0]>) =>
    publishSpawnAccount({ ...spawn('antigravity', false), ...over, deps }, PANE_KEY, false, null)

  const assembled = await runAsm('agy', cfg)
  const bDir = antigravityProfileDir(dir, 'acct-b')
  expect(assembled.launchCommand).toContain('id:acct-b')
  expect(cfg.agentEnv.ORCA_AGY_PIN).toBe('id:acct-b')
  expect(assembled.antigravityInteractiveRoute).toEqual({ accountId: 'acct-b', profileDir: bDir })
  const cfgPath = (id: string) =>
    join(antigravityProfileDir(dir, id), ANTIGRAVITY_PROFILE_APP_DATA_DIR_NAME, 'settings.json')
  expect(JSON.parse(readFileSync(cfgPath('acct-b'), 'utf8')).trustedWorkspaces).toEqual([ws])
  expect(() => readFileSync(cfgPath('acct-a'), 'utf8')).toThrow()

  AGY_HOST_SELECTION.note({ selectedAccountId: 'acct-c', accounts: [] })
  const p = await prep({
    launchAgent: undefined,
    command: assembled.spawnOptions.command,
    env: { ...assembled.env, AGY_ADC_AUTH: '1' },
    spawnOptions: assembled.spawnOptions,
    resolvedRoute: assembled.antigravityInteractiveRoute
  })
  expect(p.accountId).toBe('acct-b')
  AGY_HOST_SELECTION.note({ selectedAccountId: 'acct-a', accounts: [] })
  pub({
    ...spawn(undefined, false),
    launchCommand: assembled.launchCommand,
    antigravityLaunchAccountId: p.accountId,
    antigravityLaunchSelectionRevision: p.revision
  })
  expect(noted).toEqual([[PTY_ID, 'acct-b', null]])
  await flushTerminalPaneAccounts()
  resetTerminalPaneAccountRegistryForTests()
  await warmTerminalPaneAccounts()
  expect(peekTerminalPaneAccount(PTY_ID)).toMatchObject({
    provider: 'antigravity',
    accountId: 'acct-b'
  })

  const def = await prep({ resolvedRoute: null })
  expect(def.accountId).toBe('')
  noted.length = 0
  pub({ antigravityLaunchAccountId: def.accountId })
  expect(noted).toEqual([[PTY_ID, '', null]])
  expect(peekTerminalPaneAccount(PTY_ID)).toMatchObject({
    provider: 'antigravity',
    accountId: null
  })
  const adc = await prep({ env: { AGY_ADC_AUTH: '1' }, resolvedRoute: null })
  expect(adc.accountId).toBeUndefined()

  expect((await runAsm('my-wrapper')).antigravityInteractiveRoute).toBeUndefined()
  pub({
    result: { id: PTY_ID, incarnationId: 'new', isReattach: true },
    antigravityLaunchAccountId: 'acct-c'
  })
  expect(peekTerminalPaneAccount(PTY_ID)).toMatchObject({
    provider: 'antigravity',
    accountId: null
  })
  pub({ launchCommand: undefined, antigravityLaunchAccountId: undefined })
  expect(peekTerminalPaneAccount(PTY_ID)).toBeNull()
  isolatedAgy = false
  pub({ antigravityLaunchSelectionRevision: AGY_HOST_SELECTION.selectionRevision() - 1 })
  expect(peekTerminalPaneAccount(PTY_ID)).toBeNull()
})
