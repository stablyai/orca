import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  CLAUDE_ACCOUNT_PIN_ENV,
  decodeClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-account-pin'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import {
  committingSpawn,
  registerBoundPty
} from '../../terminal/layout/bind-first-pane.test-fixture'
import * as installedRouter from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import {
  claudeSystemDefaultHasOtherLogin,
  readClaudeSystemDefaultSignInIssue
} from '../../../claude-accounts/selection/claude-system-default-sign-in'
import { accountHoldsNoLogin } from '../../../claude-accounts/selection/claude-account-selection-sync'

vi.mock('../../../plugins/installation/plugin-atomic-file-write', () => ({
  writePluginFileAtomically: async () => {}
}))

vi.mock(
  '../../../claude-accounts/selection/claude-account-selection-sync',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    accountHoldsNoLogin: vi.fn(async () => false)
  })
)

vi.mock('../../../claude-accounts/selection/claude-system-default-sign-in', () => ({
  readClaudeSystemDefaultSignInIssue: vi.fn(async () => undefined),
  claudeSystemDefaultHasOtherLogin: vi.fn(async () => false)
}))

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '99999999-9999-4999-8999-999999999901'
const PANE_KEY = `${TAB}:${LEAF}`

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  const userData = tempDir('claude-session-move-userdata-')
  setAppEnvironment({
    getPath: () => userData,
    getAppPath: () => userData,
    getVersion: () => '0.0.0',
    isPackaged: () => true,
    getCliLauncherPath: () => null,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: () => []
  })
  vi.stubEnv('SHELL', '/bin/zsh')
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(readClaudeSystemDefaultSignInIssue).mockReset()
  vi.mocked(claudeSystemDefaultHasOtherLogin).mockReset()
  vi.mocked(accountHoldsNoLogin).mockReset().mockResolvedValue(false)
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

class TestRuntime extends OrcaRuntimeService {
  get claudeSessionMoves() {
    return this.parts.usageLimits.claudeSessionMoves
  }

  markWsl(ptyId: string): void {
    const pty = this.parts.records.ptysById.get(ptyId)
    if (pty) {
      pty.launchAgent = 'claude'
      this.parts.records.terminalIdentity.setPtyIsWsl(pty, true)
    }
  }

  markClaudeLaunch(ptyId: string): void {
    const pty = this.parts.records.ptysById.get(ptyId)
    if (pty) {
      pty.launchAgent = 'claude'
    }
  }

  useClaudeAccounts(state: ClaudeRateLimitAccountsState): void {
    vi.spyOn(this.parts.host.accounts, 'getClaudeAccountsSnapshot').mockReturnValue(state)
  }

  restartNote(ptyId: string) {
    return this.parts.usageLimits['paneMoves'].claude.restartedPanes.get(ptyId)
  }

  recordedAgentEnv(ptyId: string) {
    return this.parts.records.ptysById.get(ptyId)?.launchConfig?.agentEnv
  }

  recordAgentEnv(ptyId: string, agentEnv: Record<string, string>): void {
    const pty = this.parts.records.ptysById.get(ptyId)
    if (pty) {
      pty.launchConfig = { agentArgs: '', agentEnv }
    }
  }

  replaceIncarnation(ptyId: string): void {
    const pty = this.parts.records.ptysById.get(ptyId)
    if (pty) {
      Object.assign(pty, { incarnationId: 'replaced' })
    }
  }

  /** Shows a recorded Claude 2.1.316 screen in the terminal. */
  async showClaudeScreen(ptyId: string, prompt: 'empty' | 'middle'): Promise<void> {
    const name = `claude-2-1-316-default-unlabelled-${prompt}.txt`
    this.parts.ingestion.onPtyData(
      ptyId,
      readFileSync(join(__dirname, '../../__fixtures__', name), 'utf8'),
      1
    )
    await this.parts.screens.headlessTerminals.get(ptyId)?.writeChain
  }

  /** Runs `onScan` at each check for the conversation live in another pane. */
  onLiveElsewhereScan(onScan: (scan: number) => void | Promise<void>): void {
    let scans = 0
    const { providerSessionHolders } = this.parts.resume
    const scan = providerSessionHolders.isLiveInAnotherPane.bind(providerSessionHolders)
    vi.spyOn(providerSessionHolders, 'isLiveInAnotherPane').mockImplementation(async (...args) => {
      await onScan(++scans)
      return scan(...args)
    })
  }
}

const managedAccount = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: tempDir(`claude-session-move-${id}-`),
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

let systemDefaultHome = ''
beforeEach(() => {
  systemDefaultHome = tempDir('claude-session-move-system-default-')
})

const accountsState = (accounts: ClaudeManagedAccount[]): ClaudeRateLimitAccountsState => ({
  accounts: accounts.map(({ managedAuthPath, ...account }) => ({
    ...account,
    home: managedAuthPath
  })),
  activeAccountId: accounts[0]?.id ?? null,
  systemDefaultHome
})

const transcriptIn = (configDir: string, sessionId: string): string => {
  const dir = join(configDir, 'projects', 'ws')
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${sessionId}.jsonl`)
  writeFileSync(path, '{}\n')
  return path
}

/** The conversation in the first folder, its history shared with the others as Orca links it. */
const sharedTranscript = (sessionId: string, ...configDirs: string[]): string =>
  configDirs.map((configDir) => transcriptIn(configDir, sessionId))[0]

/** A row for conversation `s-a` of the first folder, its history shared with the others. */
const sharedSession = (
  ...configDirs: string[]
): Pick<AgentStatusIpcPayload, 'providerSession'> => ({
  providerSession: {
    key: 'session_id',
    id: 's-a',
    transcriptPath: sharedTranscript('s-a', ...configDirs)
  }
})

function setupRuntime(args: {
  accounts: ClaudeManagedAccount[]
  row: Partial<AgentStatusIpcPayload>
  wsl?: boolean
  foreground?: string
  cachedForeground?: string
}) {
  const folder = tempDir('claude-session-move-ws-')
  const tab: TerminalTab = {
    id: TAB,
    ptyId: 'pty-1',
    worktreeId: WORKSPACE,
    title: 'Terminal',
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  let session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [WORKSPACE]: [tab] },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: 'pty-1' }
      }
    }
  }
  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next) => {
            session = next
          }
        }
      },
      getSettings: () => ({
        claudeManagedAccounts: args.accounts,
        activeClaudeManagedAccountId: args.accounts[0]?.id ?? null
      })
    })
  )
  const rows: AgentStatusIpcPayload[] = [
    {
      state: 'done',
      prompt: '',
      agentType: 'claude',
      paneKey: PANE_KEY,
      connectionId: null,
      receivedAt: 1,
      stateStartedAt: 1,
      ...args.row
    }
  ]
  const runtime = new TestRuntime(store, undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => (paneKey === PANE_KEY ? rows : [])
  })
  let { foreground, cachedForeground } = args
  const front = (name: string): void => {
    foreground = name
    cachedForeground = name
  }
  let onFreshRead: (() => void) | undefined
  /** Runs `run` once, right after the next fresh read of the program in front. */
  const afterFreshRead = (run: () => void): void => {
    onFreshRead = run
  }
  const stopped: string[] = []
  const spawned: { command: string | undefined; env: Record<string, string> | undefined }[] = []
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    spawn: committingSpawn(runtime, async ({ command, env }) => {
      spawned.push({ command, env })
      return { id: `pty-new-${spawned.length}` }
    }),
    getSize: () => ({ cols: 100, rows: 30 }),
    getForegroundProcess: async () => cachedForeground ?? foreground ?? 'claude',
    confirmForegroundProcess: async () => {
      const name = foreground ?? 'claude'
      const run = onFreshRead
      onFreshRead = undefined
      run?.()
      return name
    }
  })
  registerBoundPty(runtime, 'pty-1', WORKSPACE, null, { tabId: TAB, leafId: LEAF })
  if (args.wsl) {
    runtime.markWsl('pty-1')
  } else {
    runtime.markClaudeLaunch('pty-1')
  }
  runtime.useClaudeAccounts(accountsState(args.accounts))
  return { runtime, rows, stopped, spawned, front, afterFreshRead }
}

function mockRouter(overrides: {
  prepared: string
  onPrepare?: () => void
  accountLogin?: () => { email: string } | null
  systemDefaultLogin?: () => { email: string } | null
}): void {
  const router = {
    savedAccount: (id: string) => ({ id, managedAuthRuntime: 'host' }),
    coveredBySystemDefault: () => false,
    accountLogin: overrides.accountLogin ?? (() => ({ email: 'b@example.com' })),
    systemDefaultLogin: overrides.systemDefaultLogin ?? (() => null),
    prepareAccount: async () => {
      overrides.onPrepare?.()
      return overrides.prepared
    },
    systemDefaultHome: () => '/profiles/default'
  }
  vi.spyOn(installedRouter, 'getClaudeProfileRouter').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a move reads only these six router methods.
    router as unknown as ReturnType<typeof installedRouter.getClaudeProfileRouter>
  )
}

const pinOf = (env: Record<string, string> | undefined) =>
  decodeClaudeAccountPin(env?.[CLAUDE_ACCOUNT_PIN_ENV])

describe('ClaudeSessionAccountMoves', () => {
  it('restarts only that terminal, resuming its conversation pinned to the chosen account', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, stopped, spawned } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: true
    })
    expect(stopped).toEqual(['pty-1'])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].command).toContain('s-a')
    expect(pinOf(spawned[0].env)).toEqual({ kind: 'config-dir', configDir: b.managedAuthPath })
    // Kept in the recipe, so a later restart of the replacement launches pinned again.
    expect(pinOf(runtime.recordedAgentEnv('pty-new-1'))).toEqual(pinOf(spawned[0].env))
    expect(runtime.restartNote('pty-new-1')?.accountId).toBe(b.id)
  })

  it('reads a conversation resumed into a moved terminal before its first hook', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, rows } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: true
    })
    // The launch-seeded row of another resume, which names no folder of its own yet.
    rows[0].providerSessionOnly = true
    rows[0].providerSession = {
      key: 'session_id',
      id: 's-b',
      transcriptPath: sharedTranscript('s-b', a.managedAuthPath)
    }
    expect((await runtime.claudeSessionMoves.describe(PANE_KEY)).sessionId).toBe('s-b')
  })

  it('moves a mid-turn Claude only when the caller agrees to stop its work in that terminal', async () => {
    const a = managedAccount('account-a')
    const { runtime, stopped } = setupRuntime({
      accounts: [a],
      row: {
        state: 'working',
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: sharedTranscript('s-a', a.managedAuthPath, systemDefaultHome)
        }
      }
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: null })).toEqual({
      ok: false,
      reason: 'working'
    })
    expect(
      await runtime.claudeSessionMoves.move({
        paneKey: PANE_KEY,
        accountId: null,
        stopWork: true,
        sessionId: 's-other'
      })
    ).toEqual({ ok: false, reason: 'session_changed' })
    const { terminal } = await runtime.claudeSessionMoves.describe(PANE_KEY)
    expect(terminal?.ptyId).toBe('pty-1')
    for (const replaced of [
      { ptyId: 'pty-0', incarnationId: terminal?.incarnationId ?? null },
      { ptyId: 'pty-1', incarnationId: 'replaced' }
    ]) {
      expect(
        await runtime.claudeSessionMoves.move({
          paneKey: PANE_KEY,
          accountId: null,
          stopWork: true,
          sessionId: 's-a',
          terminal: replaced
        })
      ).toEqual({ ok: false, reason: 'session_changed' })
    }
    expect(stopped).toEqual([])
    expect(
      await runtime.claudeSessionMoves.move({
        paneKey: PANE_KEY,
        accountId: null,
        stopWork: true,
        sessionId: 's-a',
        terminal: terminal ?? undefined
      })
    ).toEqual({ ok: true })
    expect(stopped).toEqual(['pty-1'])
  })

  it('refuses a System default without a usable login before the stop, unless the terminal carries its own', async () => {
    const a = managedAccount('account-a')
    // A System default pin keeps the terminal's recorded env login or credential header.
    const recordedLogins: Record<string, string>[] = [
      { ANTHROPIC_AUTH_TOKEN: 'recorded-token' },
      { ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer recorded-token' }
    ]
    for (const recorded of recordedLogins) {
      const { runtime, stopped } = setupRuntime({
        accounts: [a],
        row: sharedSession(a.managedAuthPath, systemDefaultHome)
      })
      // Signed in at the call, signed out by the last check before the stop.
      vi.mocked(readClaudeSystemDefaultSignInIssue)
        .mockResolvedValueOnce(undefined)
        .mockResolvedValue('expired')
      expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: null })).toEqual(
        { ok: false, reason: 'needs_sign_in' }
      )
      expect(stopped).toEqual([])
      runtime.recordAgentEnv('pty-1', recorded)
      expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: null })).toEqual(
        { ok: true }
      )
    }
  })

  it('asks to stop a turn that starts while the account is prepared', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, rows, stopped } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    mockRouter({
      prepared: b.managedAuthPath,
      onPrepare: () => {
        rows[0].state = 'working'
      }
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'working'
    })
    expect(stopped).toEqual([])
    expect(
      await runtime.claudeSessionMoves.move({
        paneKey: PANE_KEY,
        accountId: b.id,
        stopWork: true
      })
    ).toEqual({ ok: true })
    expect(stopped).toEqual(['pty-1'])
  })

  it('names a conversation that changes while the account is prepared, and stops nothing', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, rows, stopped } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    mockRouter({
      prepared: b.managedAuthPath,
      onPrepare: () => {
        rows[0].providerSession = {
          key: 'session_id',
          id: 's-b',
          transcriptPath: sharedTranscript('s-b', a.managedAuthPath, b.managedAuthPath)
        }
      }
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'session_changed'
    })
    expect(stopped).toEqual([])
  })

  it('refuses a folder whose account signs out while it is prepared, before the stop', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, stopped } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    let signedIn = true
    mockRouter({
      prepared: b.managedAuthPath,
      onPrepare: () => {
        signedIn = false
      },
      accountLogin: () => (signedIn ? { email: 'b@example.com' } : null)
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'needs_sign_in'
    })
    expect(stopped).toEqual([])
  })

  it('refuses a folder account the host selection refuses too, before the stop', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    for (const refusal of ['another login in its folder', 'no login in its store'] as const) {
      const { runtime, stopped } = setupRuntime({
        accounts: [a, b],
        row: sharedSession(a.managedAuthPath, b.managedAuthPath)
      })
      mockRouter({ prepared: b.managedAuthPath })
      if (refusal === 'another login in its folder') {
        const state = accountsState([a, b])
        runtime.useClaudeAccounts({
          ...state,
          accounts: state.accounts.map((account) =>
            account.id === b.id ? { ...account, needsSignIn: true } : account
          )
        })
      } else {
        vi.mocked(accountHoldsNoLogin).mockResolvedValueOnce(true)
      }
      expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual(
        { ok: false, reason: 'needs_sign_in' }
      )
      expect(stopped).toEqual([])
    }
  })

  it('stops only the terminal it first read, though another takes its id before the stop', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    for (const replacedAt of ['account preparation', 'last live-pane scan'] as const) {
      const { runtime, stopped } = setupRuntime({
        accounts: [a, b],
        row: sharedSession(a.managedAuthPath, b.managedAuthPath)
      })
      const replaceAt = (at: typeof replacedAt): void => {
        if (at === replacedAt) {
          runtime.replaceIncarnation('pty-1')
        }
      }
      mockRouter({
        prepared: b.managedAuthPath,
        onPrepare: () => replaceAt('account preparation')
      })
      runtime.onLiveElsewhereScan((scan) => {
        if (scan === 2) {
          replaceAt('last live-pane scan')
        }
      })
      expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual(
        { ok: false, reason: 'session_changed' }
      )
      expect(stopped).toEqual([])
    }
  })

  it('refuses a System default that loses the account an earlier check found, unless another login stands in', async () => {
    const a = managedAccount('account-a')
    // Scan 1 comes before the last awaited check, scan 2 after it; neither reports a sign-in issue.
    for (const lostAtScan of [1, 2]) {
      for (const otherLogin of [false, true]) {
        const { runtime, stopped } = setupRuntime({
          accounts: [a],
          row: sharedSession(a.managedAuthPath, systemDefaultHome)
        })
        vi.mocked(claudeSystemDefaultHasOtherLogin).mockResolvedValue(otherLogin)
        let signedIn = true
        mockRouter({
          prepared: systemDefaultHome,
          systemDefaultLogin: () => (signedIn ? { email: 'me@example.com' } : null)
        })
        runtime.onLiveElsewhereScan((scan) => {
          signedIn = scan < lostAtScan
        })
        expect(
          await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: null })
        ).toEqual(otherLogin ? { ok: true } : { ok: false, reason: 'needs_sign_in' })
        expect(stopped).toEqual(otherLogin ? ['pty-1'] : [])
      }
    }
  })

  it('refuses a move whose last check before the stop throws, and stops nothing', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, stopped } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    let unreadable = false
    mockRouter({
      prepared: b.managedAuthPath,
      accountLogin: () => {
        if (unreadable) {
          throw new Error('unreadable login')
        }
        return { email: 'b@example.com' }
      }
    })
    runtime.onLiveElsewhereScan((scan) => {
      unreadable = scan === 2
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'busy'
    })
    expect(stopped).toEqual([])
  })

  it('refuses a move that would stop another program in front of the terminal, and stops nothing', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    for (const [cachedForeground, foreground, moves] of [
      ['vim', 'vim', false],
      // The cached name still shows Claude for a while after it exits.
      ['claude', 'vim', false],
      ['-zsh', '-zsh', true]
    ] as const) {
      const { runtime, stopped } = setupRuntime({
        accounts: [a, b],
        row: sharedSession(a.managedAuthPath, b.managedAuthPath),
        foreground,
        cachedForeground
      })
      mockRouter({ prepared: b.managedAuthPath })
      expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual(
        moves ? { ok: true } : { ok: false, reason: 'other_program' }
      )
      expect(stopped).toEqual(moves ? ['pty-1'] : [])
    }
    // A turn inside tmux would go on there beside its resumed copy.
    const tmux = setupRuntime({
      accounts: [a, b],
      row: { state: 'working', ...sharedSession(a.managedAuthPath, b.managedAuthPath) },
      foreground: 'tmux'
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(
      await tmux.runtime.claudeSessionMoves.move({
        paneKey: PANE_KEY,
        accountId: b.id,
        stopWork: true
      })
    ).toEqual({ ok: false, reason: 'other_program' })
    expect(tmux.stopped).toEqual([])
    // A program started while the live-pane scan after the awaited checks runs.
    const { runtime, stopped, front } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    mockRouter({ prepared: b.managedAuthPath })
    runtime.onLiveElsewhereScan((scan) => {
      if (scan === 2) {
        front('vim')
      }
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'other_program'
    })
    expect(stopped).toEqual([])
  })

  it('refuses a move while a Claude no hook has named is in front, and stops nothing', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, rows, stopped, front, afterFreshRead } = setupRuntime({
      accounts: [a, b],
      row: sharedSession(a.managedAuthPath, b.managedAuthPath)
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: true
    })
    // The moved terminal's launch-seeded row, while a Claude started in it has sent no hook yet.
    rows[0].providerSessionOnly = true
    mockRouter({ prepared: a.managedAuthPath })
    const moveBack = () =>
      runtime.claudeSessionMoves.move({
        paneKey: PANE_KEY,
        accountId: a.id,
        sessionId: 's-a'
      })
    expect(await moveBack()).toEqual({ ok: false, reason: 'busy' })
    // Another program taking the front after that read must not make the pane look free.
    afterFreshRead(() => front('vim'))
    expect(await moveBack()).toEqual({ ok: false, reason: 'busy' })
    expect(stopped).toEqual(['pty-1'])
  })

  it('refuses a move that would discard text typed in the prompt, and stops nothing', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    // Scan 2 follows the last awaited read of the prompt.
    for (const typedAtScan of [0, 2]) {
      const { runtime, stopped } = setupRuntime({
        accounts: [a, b],
        row: sharedSession(a.managedAuthPath, b.managedAuthPath)
      })
      mockRouter({ prepared: b.managedAuthPath })
      await runtime.showClaudeScreen('pty-1', typedAtScan === 0 ? 'middle' : 'empty')
      runtime.onLiveElsewhereScan(async (scan) => {
        if (scan === typedAtScan) {
          await runtime.showClaudeScreen('pty-1', 'middle')
        }
      })
      const move = () =>
        runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id, stopWork: true })
      expect(await move()).toEqual({ ok: false, reason: 'unsent_text' })
      expect(stopped).toEqual([])
      await runtime.showClaudeScreen('pty-1', 'empty')
      expect(await move()).toEqual({ ok: true })
    }
  })

  it('refuses an account whose folder cannot see the conversation, before the stop', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, stopped } = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: transcriptIn(a.managedAuthPath, 's-a')
        }
      }
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'history_unreachable'
    })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: null })).toEqual({
      ok: false,
      reason: 'history_unreachable'
    })
    expect(stopped).toEqual([])
  })

  it('keeps a conversation inside its organization', async () => {
    const a = { ...managedAccount('account-a'), organizationUuid: 'org-work' }
    const b = { ...managedAccount('account-b'), organizationUuid: 'org-home' }
    const { runtime, stopped } = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: transcriptIn(a.managedAuthPath, 's-a')
        }
      }
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(await runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })).toEqual({
      ok: false,
      reason: 'other_organization'
    })
    expect(stopped).toEqual([])
  })

  it("stops nothing for a WSL terminal or a conversation outside Orca's folders", async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const ownFolder = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-own',
          transcriptPath: transcriptIn(tempDir('claude-session-move-own-'), 's-own')
        }
      }
    })
    expect(
      await ownFolder.runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'history_elsewhere' })
    expect(ownFolder.stopped).toEqual([])

    const wsl = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: transcriptIn(a.managedAuthPath, 's-a')
        }
      },
      wsl: true
    })
    expect(
      await wsl.runtime.claudeSessionMoves.move({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'not_supported' })
    expect(wsl.stopped).toEqual([])
  })
})
