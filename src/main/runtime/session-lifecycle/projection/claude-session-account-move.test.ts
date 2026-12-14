import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

vi.mock('../../../plugins/installation/plugin-atomic-file-write', () => ({
  writePluginFileAtomically: async () => {}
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
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

class TestRuntime extends OrcaRuntimeService {
  markWsl(ptyId: string): void {
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      pty.launchAgent = 'claude'
      this.terminalIdentity.setPtyIsWsl(pty, true)
    }
  }

  markClaudeLaunch(ptyId: string): void {
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      pty.launchAgent = 'claude'
    }
  }

  useClaudeAccounts(state: ClaudeRateLimitAccountsState): void {
    vi.spyOn(this.accounts, 'getClaudeAccountsSnapshot').mockReturnValue(state)
  }

  restartNote(ptyId: string) {
    return this.restartedClaudePanes.get(ptyId)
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

function setupRuntime(args: {
  accounts: ClaudeManagedAccount[]
  row: Partial<AgentStatusIpcPayload>
  wsl?: boolean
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
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      setWorkspaceSession: (next: WorkspaceSessionState) => {
        session = next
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
  const stopped: string[] = []
  const spawned: { command: string | undefined; env: Record<string, string> | undefined }[] = []
  runtime.setPtyController({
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
    getForegroundProcess: async () => 'claude'
  })
  registerBoundPty(runtime, 'pty-1', WORKSPACE, null, { tabId: TAB, leafId: LEAF })
  if (args.wsl) {
    runtime.markWsl('pty-1')
  } else {
    runtime.markClaudeLaunch('pty-1')
  }
  runtime.useClaudeAccounts(accountsState(args.accounts))
  return { runtime, rows, stopped, spawned }
}

function mockRouter(overrides: {
  login?: boolean
  coveredBySystemDefault?: boolean
  prepared?: string
  onPrepare?: () => void
  systemDefaultHome?: string
}): void {
  const router = {
    savedAccount: (id: string) => ({ id, managedAuthRuntime: 'host' }),
    coveredBySystemDefault: () => overrides.coveredBySystemDefault === true,
    accountLogin: () => (overrides.login === false ? null : { email: 'b@example.com' }),
    prepareAccount: async () => {
      overrides.onPrepare?.()
      return overrides.prepared ?? '/profiles/b'
    },
    systemDefaultHome: () => overrides.systemDefaultHome ?? '/profiles/default'
  }
  vi.spyOn(installedRouter, 'getClaudeProfileRouter').mockReturnValue(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a move reads only these five router methods.
    router as unknown as ReturnType<typeof installedRouter.getClaudeProfileRouter>
  )
}

const pinOf = (env: Record<string, string> | undefined) =>
  decodeClaudeAccountPin(env?.[CLAUDE_ACCOUNT_PIN_ENV])

describe('moveClaudeSessionToAccount', () => {
  it('restarts only that terminal, resuming its conversation pinned to the chosen account', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, stopped, spawned } = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: sharedTranscript('s-a', a.managedAuthPath, b.managedAuthPath)
        }
      }
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: true })
    expect(stopped).toEqual(['pty-1'])
    expect(spawned).toHaveLength(1)
    expect(spawned[0].command).toContain('s-a')
    expect(pinOf(spawned[0].env)).toEqual({ kind: 'config-dir', configDir: b.managedAuthPath })
    expect(runtime.restartNote('pty-new-1')?.accountId).toBe(b.id)
  })

  it('pins System default without asking the router', async () => {
    const a = managedAccount('account-a')
    const { runtime, spawned } = setupRuntime({
      accounts: [a],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: sharedTranscript('s-a', a.managedAuthPath, systemDefaultHome)
        }
      }
    })
    const router = vi.spyOn(installedRouter, 'getClaudeProfileRouter')
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: true })
    expect(pinOf(spawned[0].env)).toEqual({ kind: 'system-default' })
    expect(router).not.toHaveBeenCalled()
  })

  it('runs an account whose own folder has no login on System default', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, spawned } = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: sharedTranscript('s-a', a.managedAuthPath, systemDefaultHome)
        }
      }
    })
    mockRouter({ coveredBySystemDefault: true })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: true })
    expect(pinOf(spawned[0].env)).toEqual({ kind: 'system-default' })
  })

  it('moves a mid-turn Claude only when the caller agrees to stop its work', async () => {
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
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'working' })
    expect(stopped).toEqual([])
    expect(
      await runtime.moveClaudeSessionToAccount({
        paneKey: PANE_KEY,
        accountId: null,
        stopWork: true
      })
    ).toEqual({ ok: true })
    expect(stopped).toEqual(['pty-1'])
  })

  it('asks to stop a turn that starts while the account is prepared', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, rows, stopped } = setupRuntime({
      accounts: [a, b],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: sharedTranscript('s-a', a.managedAuthPath, b.managedAuthPath)
        }
      }
    })
    mockRouter({
      prepared: b.managedAuthPath,
      onPrepare: () => {
        rows[0].state = 'working'
      }
    })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'working' })
    expect(stopped).toEqual([])
    expect(
      await runtime.moveClaudeSessionToAccount({
        paneKey: PANE_KEY,
        accountId: b.id,
        stopWork: true
      })
    ).toEqual({ ok: true })
    expect(stopped).toEqual(['pty-1'])
  })

  it('tells every caller where a moved conversation runs before its next hook', async () => {
    const a = { ...managedAccount('account-a'), organizationUuid: 'org-work' }
    const b = { ...managedAccount('account-b'), organizationUuid: 'org-work' }
    const c = { ...managedAccount('account-c'), organizationUuid: 'org-home' }
    const { runtime, rows } = setupRuntime({
      accounts: [a, b, c],
      row: {
        providerSession: {
          key: 'session_id',
          id: 's-a',
          transcriptPath: sharedTranscript('s-a', a.managedAuthPath, b.managedAuthPath)
        }
      }
    })
    expect(runtime.describeClaudeSessionAccount(PANE_KEY)).toEqual({
      folder: { kind: 'account', accountId: a.id },
      otherOrganization: [c.id]
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: true })
    // The stopped terminal exits; the restarted one's launch-seeded row repeats a's transcript.
    await runtime.onPtyExit('pty-1', 0)
    rows[0].providerSessionOnly = true
    expect(runtime.describeClaudeSessionAccount(PANE_KEY)).toEqual({
      folder: { kind: 'account', accountId: b.id },
      otherOrganization: [c.id]
    })
    expect(runtime.describeClaudeSessionAccount('tab-x:other')).toEqual({
      folder: null,
      otherOrganization: []
    })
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
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'history_unreachable' })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'history_unreachable' })
    expect(stopped).toEqual([])
  })

  it("finds System default's folder through the router when no account is saved", async () => {
    const home = tempDir('claude-session-move-router-default-')
    const { runtime, stopped } = setupRuntime({
      accounts: [],
      row: { providerSession: { key: 'session_id', id: 's-x' } }
    })
    runtime.useClaudeAccounts({ accounts: [], activeAccountId: null })
    vi.spyOn(installedRouter, 'getClaudeProfileRouter').mockReturnValue(undefined)
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'history_unreachable' })
    mockRouter({ systemDefaultHome: home })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'history_unreachable' })
    expect(stopped).toEqual([])
    transcriptIn(home, 's-x')
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: true })
  })

  it('looks for a conversation whose transcript path is unknown in the target folder', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const { runtime, stopped } = setupRuntime({
      accounts: [a, b],
      row: { providerSession: { key: 'session_id', id: 's-x' } }
    })
    mockRouter({ prepared: b.managedAuthPath })
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'history_unreachable' })
    expect(stopped).toEqual([])
    transcriptIn(b.managedAuthPath, 's-x')
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: true })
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
    expect(
      await runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'other_organization' })
    expect(stopped).toEqual([])
  })

  it('leaves the terminal where it is when nothing can move', async () => {
    const a = managedAccount('account-a')
    const b = managedAccount('account-b')
    const onA = {
      providerSession: {
        key: 'session_id' as const,
        id: 's-a',
        transcriptPath: transcriptIn(a.managedAuthPath, 's-a')
      }
    }
    const same = setupRuntime({ accounts: [a, b], row: onA })
    expect(
      await same.runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: a.id })
    ).toEqual({ ok: false, reason: 'already_there' })
    expect(
      await same.runtime.moveClaudeSessionToAccount({ paneKey: 'tab-x:other', accountId: b.id })
    ).toEqual({ ok: false, reason: 'not_found' })
    mockRouter({ login: false })
    expect(
      await same.runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'needs_sign_in' })
    expect(same.stopped).toEqual([])

    const noSession = setupRuntime({ accounts: [a, b], row: {} })
    expect(
      await noSession.runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'no_session' })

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
      await ownFolder.runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: b.id })
    ).toEqual({ ok: false, reason: 'history_elsewhere' })
    expect(ownFolder.stopped).toEqual([])

    const wsl = setupRuntime({ accounts: [a, b], row: onA, wsl: true })
    expect(
      await wsl.runtime.moveClaudeSessionToAccount({ paneKey: PANE_KEY, accountId: null })
    ).toEqual({ ok: false, reason: 'not_supported' })
    expect(wsl.stopped).toEqual([])
  })
})
