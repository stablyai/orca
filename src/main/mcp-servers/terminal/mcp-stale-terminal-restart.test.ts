import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalTab } from '../../../shared/workspace-layout/terminal-tab-types'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../runtime/construction/test-context/runtime-durable-store-fixture'
import { CODEX_ASYNC_QUESTION_TOOL } from '../../../shared/native-chat/input/questions/codex-async-question-input'
import * as hostReadableTranscriptPath from '../../native-chat/transcript-discovery/host-readable-transcript-path'
import { terminalMcpPanes } from './terminal-mcp-panes'
import * as terminalMcpLaunch from './terminal-mcp-launch'

// Its fixture registers terminals before any layout binds them, which only the window-owned path allows.
vi.mock('../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

// The shared pane records save on a queue that outlives each test, into the userData folder its
// afterEach removes; kept off disk so nothing writes there during that removal.
vi.mock('../../plugins/installation/plugin-atomic-file-write', () => ({
  writePluginFileAtomically: async () => {}
}))

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'

const dirs: string[] = []
const tempDir = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

const makeRow = (
  paneKey: string,
  overrides: Partial<AgentStatusIpcPayload>
): AgentStatusIpcPayload => ({
  state: 'done',
  prompt: '',
  agentType: 'claude',
  paneKey,
  connectionId: null,
  receivedAt: 1,
  stateStartedAt: 1,
  ...overrides
})

const makeTab = (ptyId: string, tabId: string): TerminalTab => ({
  id: tabId,
  ptyId,
  worktreeId: WORKSPACE,
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
})

beforeEach(() => {
  const userData = tempDir('mcp-stale-restart-userdata-')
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
  vi.spyOn(terminalMcpLaunch, 'currentTerminalMcpFingerprints').mockImplementation(
    async (panes) => {
      return new Map(panes.map((pane) => [pane, 'new-fingerprint']))
    }
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

class TestRuntime extends OrcaRuntimeService {
  setPtyLaunchMeta(
    ptyId: string,
    agent: 'claude' | 'codex',
    isWsl: boolean,
    wslDistro?: string | null
  ): void {
    const pty = this.ptysById.get(ptyId)
    if (pty) {
      pty.launchAgent = agent
      if (isWsl) {
        this.terminalIdentity.setPtyIsWsl(pty, true)
      }
      if (wslDistro !== undefined) {
        this.terminalIdentity.setPtyWslDistro(pty, wslDistro)
      }
    }
  }

  getAgentTeams() {
    return this.claudeAgentTeams
  }

  useClaudeAccounts(read: () => Promise<ClaudeRateLimitAccountsState>) {
    return vi.spyOn(this.accounts, 'readClaudeAccountsAsync').mockImplementation(read)
  }

  noteClaudeRestart(ptyId: string, sessionId: string, accountId: string) {
    this.restartedClaudePanes.set(ptyId, {
      session: { key: 'session_id', id: sessionId },
      accountId
    })
  }
}

function setupRuntime(args: {
  panes: {
    ptyId: string
    leafId: string
    tabId?: string
    agent?: 'claude' | 'codex'
    isWsl?: boolean
    wslDistro?: string | null
    savedPtyId?: string
    terminalHandle?: string
    rows?: AgentStatusIpcPayload[]
  }[]
  claudeManagedAccounts?: ClaudeManagedAccount[]
  activeClaudeManagedAccountId?: string
}) {
  const folder = tempDir('mcp-stale-restart-ws-')
  const tabs: TerminalTab[] = []
  const layouts: WorkspaceSessionState['terminalLayoutsByTabId'] = {}
  const rowsByPaneKey = new Map<string, AgentStatusIpcPayload[]>()

  for (const spec of args.panes) {
    const tabId = spec.tabId ?? TAB
    if (!tabs.some((tab) => tab.id === tabId)) {
      tabs.push(makeTab(spec.savedPtyId ?? spec.ptyId, tabId))
    }
    const existing = layouts[tabId]
    layouts[tabId] = {
      root: existing?.root ?? { type: 'leaf', leafId: spec.leafId },
      activeLeafId: existing?.activeLeafId ?? spec.leafId,
      expandedLeafId: null,
      ptyIdsByLeafId: {
        ...existing?.ptyIdsByLeafId,
        [spec.leafId]: spec.savedPtyId ?? spec.ptyId
      }
    }
    rowsByPaneKey.set(`${tabId}:${spec.leafId}`, spec.rows ?? [])
  }

  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [WORKSPACE]: tabs },
    terminalLayoutsByTabId: layouts
  }
  const workspace = storeFolderWorkspace({
    id: 'ws',
    projectGroupId: 'group',
    folderPath: folder
  })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      getSettings: () => ({
        claudeManagedAccounts: args.claudeManagedAccounts ?? [],
        activeClaudeManagedAccountId: args.activeClaudeManagedAccountId ?? null
      })
    })
  )
  const runtime = new TestRuntime(store, undefined, {
    getAgentProviderSessionRowsForPane: (paneKey) => rowsByPaneKey.get(paneKey) ?? []
  })
  const stopped: string[] = []
  const spawned = new Map<string | undefined, string | undefined>()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    spawn: async ({ leafId, command }) => {
      spawned.set(leafId, command)
      return { id: `pty-new-${spawned.size}` }
    },
    getForegroundProcess: async (ptyId: string) =>
      args.panes.find((pane) => pane.ptyId === ptyId)?.agent ?? 'claude'
  })
  const recordedIds: string[] = []
  for (const spec of args.panes) {
    const tabId = spec.tabId ?? TAB
    runtime.registerPty(spec.ptyId, WORKSPACE, null, {
      tabId,
      leafId: spec.leafId,
      ...(spec.terminalHandle ? { terminalHandle: spec.terminalHandle } : {})
    })
    runtime.setPtyLaunchMeta(
      spec.ptyId,
      spec.agent ?? 'claude',
      Boolean(spec.isWsl),
      spec.wslDistro
    )
    terminalMcpPanes.record(spec.ptyId, {
      agent: spec.agent ?? 'claude',
      workspaceKey: WORKSPACE,
      workspaceId: WORKSPACE,
      wsl: Boolean(spec.isWsl),
      ...(spec.wslDistro !== undefined ? { wslDistro: spec.wslDistro } : {}),
      fingerprint: 'old-fingerprint'
    })
    recordedIds.push(spec.ptyId)
  }
  return {
    runtime,
    folder,
    stopped,
    spawned,
    rowsByPaneKey,
    cleanup: () => terminalMcpPanes.forget(recordedIds)
  }
}

describe('stale MCP terminal counting and restart safety', () => {
  it('excludes busy panes (working, blocked, waiting/async-question, active background commands, live subagents) from restartable and counts busy', async () => {
    const transcriptDir = tempDir('mcp-stale-transcripts-')
    const makeTranscript = (name: string): string => {
      const path = join(transcriptDir, `${name}.jsonl`)
      writeFileSync(path, '{}\n')
      return path
    }
    const { runtime, cleanup } = setupRuntime({
      panes: [
        {
          ptyId: 'pty-idle-done',
          leafId: '11111111-1111-4111-8111-111111111101',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111101`, {
              state: 'done',
              providerSession: {
                key: 'session_id',
                id: 's-done',
                transcriptPath: makeTranscript('done')
              }
            })
          ]
        },
        {
          ptyId: 'pty-waiting-prompt',
          leafId: '11111111-1111-4111-8111-111111111102',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111102`, {
              state: 'waiting',
              providerSession: {
                key: 'session_id',
                id: 's-wait',
                transcriptPath: makeTranscript('wait')
              }
            })
          ]
        },
        {
          ptyId: 'pty-codex-async-question',
          leafId: '11111111-1111-4111-8111-111111111107',
          agent: 'codex',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111107`, {
              agentType: 'codex',
              state: 'waiting',
              toolName: CODEX_ASYNC_QUESTION_TOOL,
              providerSession: {
                key: 'session_id',
                id: 's-codex-wait',
                transcriptPath: makeTranscript('codex-wait')
              }
            })
          ]
        },
        {
          ptyId: 'pty-working',
          leafId: '11111111-1111-4111-8111-111111111103',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111103`, {
              state: 'working',
              providerSession: {
                key: 'session_id',
                id: 's-work',
                transcriptPath: makeTranscript('work')
              }
            })
          ]
        },
        {
          ptyId: 'pty-blocked',
          leafId: '11111111-1111-4111-8111-111111111104',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111104`, {
              state: 'blocked',
              providerSession: {
                key: 'session_id',
                id: 's-block',
                transcriptPath: makeTranscript('block')
              }
            })
          ]
        },
        {
          ptyId: 'pty-bg-cmd',
          leafId: '11111111-1111-4111-8111-111111111105',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111105`, {
              state: 'done',
              backgroundCommands: ['pnpm test --watch'],
              providerSession: {
                key: 'session_id',
                id: 's-bg',
                transcriptPath: makeTranscript('bg')
              }
            })
          ]
        },
        {
          ptyId: 'pty-subagent',
          leafId: '11111111-1111-4111-8111-111111111106',
          rows: [
            makeRow(`${TAB}:11111111-1111-4111-8111-111111111106`, {
              state: 'waiting',
              subagents: [{ id: 'sub-1', state: 'working', startedAt: 1 }],
              providerSession: {
                key: 'session_id',
                id: 's-sub',
                transcriptPath: makeTranscript('sub')
              }
            })
          ]
        }
      ]
    })
    try {
      expect(await runtime.countMcpStaleTerminals()).toEqual({
        count: 7,
        restartable: 1,
        busy: 6
      })
    } finally {
      cleanup()
    }
  })

  it('excludes Agent Teams leads, duplicate session holders, and saved-layout mismatches from restartable', async () => {
    const transcriptDir = tempDir('mcp-stale-guards-')
    const transcript = join(transcriptDir, 'conv.jsonl')
    writeFileSync(transcript, '{}\n')

    const { runtime, cleanup } = setupRuntime({
      panes: [
        {
          ptyId: 'pty-team-lead',
          leafId: '22222222-2222-4222-8222-222222222201',
          terminalHandle: 'term_lead_1',
          rows: [
            makeRow(`${TAB}:22222222-2222-4222-8222-222222222201`, {
              state: 'done',
              providerSession: { key: 'session_id', id: 's-team', transcriptPath: transcript }
            })
          ]
        },
        {
          ptyId: 'pty-dup-1',
          leafId: '22222222-2222-4222-8222-222222222202',
          rows: [
            makeRow(`${TAB}:22222222-2222-4222-8222-222222222202`, {
              state: 'done',
              providerSession: { key: 'session_id', id: 's-dup', transcriptPath: transcript }
            })
          ]
        },
        {
          ptyId: 'pty-dup-2',
          leafId: '22222222-2222-4222-8222-222222222203',
          rows: [
            makeRow(`${TAB}:22222222-2222-4222-8222-222222222203`, {
              state: 'done',
              providerSession: { key: 'session_id', id: 's-dup', transcriptPath: transcript }
            })
          ]
        },
        {
          ptyId: 'pty-layout-mismatch',
          leafId: '22222222-2222-4222-8222-222222222204',
          savedPtyId: 'pty-other-owner',
          rows: [
            makeRow(`${TAB}:22222222-2222-4222-8222-222222222204`, {
              state: 'done',
              providerSession: { key: 'session_id', id: 's-mismatch', transcriptPath: transcript }
            })
          ]
        }
      ]
    })
    try {
      vi.spyOn(runtime.getAgentTeams(), 'holdsHandle').mockImplementation(
        (handle) => handle === 'term_lead_1'
      )

      expect(await runtime.countMcpStaleTerminals()).toEqual({
        count: 4,
        restartable: 0,
        busy: 0
      })
    } finally {
      cleanup()
    }
  })

  it('verifies WSL guest transcripts against the pane distro and refuses missing or unpinned WSL transcripts', async () => {
    const existingGuestPath = '/home/alice/.claude/projects/ws/wsl-session-exists.jsonl'
    const missingGuestPath = '/home/alice/.claude/projects/ws/wsl-session-missing.jsonl'
    const probeSpy = vi
      .spyOn(hostReadableTranscriptPath, 'toHostReadableTranscriptPath')
      .mockImplementation(async (transcriptPath, deps) => {
        if (deps?.wslDistro === 'Ubuntu' && transcriptPath === existingGuestPath) {
          return '\\\\wsl.localhost\\Ubuntu\\home\\alice\\.claude\\projects\\ws\\wsl-session-exists.jsonl'
        }
        return null
      })

    const { runtime, cleanup } = setupRuntime({
      panes: [
        {
          ptyId: 'pty-wsl-accessible',
          leafId: '33333333-3333-4333-8333-333333333301',
          isWsl: true,
          wslDistro: 'Ubuntu',
          rows: [
            makeRow(`${TAB}:33333333-3333-4333-8333-333333333301`, {
              state: 'done',
              providerSession: {
                key: 'session_id',
                id: 'wsl-session-exists',
                transcriptPath: existingGuestPath
              }
            })
          ]
        },
        {
          ptyId: 'pty-wsl-missing-transcript',
          leafId: '33333333-3333-4333-8333-333333333302',
          isWsl: true,
          wslDistro: 'Ubuntu',
          rows: [
            makeRow(`${TAB}:33333333-3333-4333-8333-333333333302`, {
              state: 'done',
              sessionBoundary: true,
              providerSession: {
                key: 'session_id',
                id: 'wsl-session-missing',
                transcriptPath: missingGuestPath
              }
            })
          ]
        },
        {
          ptyId: 'pty-wsl-unknown-distro',
          leafId: '33333333-3333-4333-8333-333333333303',
          isWsl: true,
          wslDistro: null,
          rows: [
            makeRow(`${TAB}:33333333-3333-4333-8333-333333333303`, {
              state: 'done',
              providerSession: {
                key: 'session_id',
                id: 'wsl-session-nodistro',
                transcriptPath: existingGuestPath
              }
            })
          ]
        }
      ]
    })
    try {
      expect(await runtime.countMcpStaleTerminals()).toEqual({
        count: 3,
        restartable: 1,
        busy: 0
      })
      expect(probeSpy).toHaveBeenCalledTimes(2)
      expect(probeSpy).toHaveBeenCalledWith(existingGuestPath, { wslDistro: 'Ubuntu' })
      expect(probeSpy).toHaveBeenCalledWith(missingGuestPath, { wslDistro: 'Ubuntu' })
    } finally {
      cleanup()
    }
  })

  it('re-checks idle state inside restartAgentPaneInPlace before stopping a pane that became busy or waiting', async () => {
    const transcriptDir = tempDir('mcp-stale-prestop-')
    const transcript = join(transcriptDir, 'conv.jsonl')
    writeFileSync(transcript, '{}\n')
    const leafId = '44444444-4444-4444-8444-444444444401'
    const paneKey = `${TAB}:${leafId}`
    const { runtime, stopped, rowsByPaneKey, cleanup } = setupRuntime({
      panes: [
        {
          ptyId: 'pty-becomes-waiting',
          leafId,
          rows: [
            makeRow(paneKey, {
              state: 'done',
              providerSession: { key: 'session_id', id: 's-race', transcriptPath: transcript }
            })
          ]
        }
      ]
    })
    try {
      const originalRestart = runtime.restartAgentPaneInPlace.bind(runtime)
      vi.spyOn(runtime, 'restartAgentPaneInPlace').mockImplementation(
        (ptyId, session, stillCurrent, beforeStop) => {
          // Simulate the idle terminal entering a waiting/question prompt before the pre-stop check runs.
          rowsByPaneKey.set(paneKey, [
            makeRow(paneKey, {
              state: 'waiting',
              toolName: CODEX_ASYNC_QUESTION_TOOL,
              providerSession: { key: 'session_id', id: 's-race', transcriptPath: transcript }
            })
          ])
          return originalRestart(ptyId, session, stillCurrent, beforeStop)
        }
      )
      const outcome = await runtime.restartMcpStaleTerminals()
      expect(outcome).toEqual({ restarted: 0, skipped: 1 })
      expect(stopped).toEqual([])
    } finally {
      cleanup()
    }
  })

  // The prefixed resume is POSIX-quoted, from a shell named by SHELL.
  describe.skipIf(process.platform === 'win32')('Claude panes under managed accounts', () => {
    beforeEach(() => {
      vi.stubEnv('SHELL', '/bin/zsh')
    })
    afterEach(() => {
      vi.unstubAllEnvs()
    })

    const managedAccount = (id: string): ClaudeManagedAccount => ({
      id,
      email: `${id}@example.com`,
      managedAuthPath: tempDir(`mcp-stale-${id}-`),
      authMethod: 'subscription-oauth',
      organizationUuid: `org-${id}`,
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    })
    const accountsState = (
      accounts: ClaudeManagedAccount[],
      activeAccountId: string
    ): ClaudeRateLimitAccountsState => ({
      accounts: accounts.map(({ managedAuthPath, ...account }) => ({
        ...account,
        home: managedAuthPath
      })),
      activeAccountId,
      systemDefaultHome: tempDir('mcp-stale-system-default-')
    })
    const transcriptIn = (configDir: string, sessionId: string): string => {
      const dir = join(configDir, 'projects', 'ws')
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `${sessionId}.jsonl`)
      writeFileSync(path, '{}\n')
      return path
    }
    const idlePane = (
      ptyId: string,
      leafId: string,
      sessionId: string,
      transcriptPath: string,
      agent: 'claude' | 'codex' = 'claude'
    ) => ({
      ptyId,
      leafId,
      agent,
      rows: [
        makeRow(`${TAB}:${leafId}`, {
          agentType: agent,
          state: 'done',
          providerSession: { key: 'session_id', id: sessionId, transcriptPath }
        })
      ]
    })

    it("resumes a pane owned by account A in A's folder while B is selected", async () => {
      const a = managedAccount('account-a')
      const b = managedAccount('account-b')
      const onA = '88888888-8888-4888-8888-888888888801'
      const onB = '88888888-8888-4888-8888-888888888802'
      const codex = '88888888-8888-4888-8888-888888888803'
      const { runtime, stopped, spawned, cleanup } = setupRuntime({
        claudeManagedAccounts: [a, b],
        activeClaudeManagedAccountId: b.id,
        panes: [
          idlePane('pty-on-a', onA, 's-a', transcriptIn(a.managedAuthPath, 's-a')),
          idlePane('pty-on-b', onB, 's-b', transcriptIn(b.managedAuthPath, 's-b')),
          idlePane('pty-codex', codex, 's-codex', transcriptIn(tempDir('codex-'), 's-c'), 'codex')
        ]
      })
      try {
        const readAccounts = runtime.useClaudeAccounts(async () => accountsState([a, b], b.id))
        expect(await runtime.restartMcpStaleTerminals()).toEqual({ restarted: 3, skipped: 0 })
        expect(stopped.sort()).toEqual(['pty-codex', 'pty-on-a', 'pty-on-b'])
        expect(spawned.get(onA)).toBe(
          `CLAUDE_CONFIG_DIR='${a.managedAuthPath}' claude '--resume' 's-a'`
        )
        expect(spawned.get(onB)).toBe("claude '--resume' 's-b'")
        expect(spawned.get(codex)).not.toContain('CLAUDE_CONFIG_DIR')
        expect(readAccounts).toHaveBeenCalledTimes(1)
      } finally {
        cleanup()
      }
    })

    it('resumes on the selected account in tcsh, which has no per-command assignment', async () => {
      const a = managedAccount('account-a')
      const b = managedAccount('account-b')
      const onA = '77777777-7777-4777-8777-777777777701'
      const { runtime, spawned, cleanup } = setupRuntime({
        claudeManagedAccounts: [a, b],
        activeClaudeManagedAccountId: b.id,
        panes: [idlePane('pty-on-a', onA, 's-a', transcriptIn(a.managedAuthPath, 's-a'))]
      })
      vi.stubEnv('SHELL', '/bin/tcsh')
      try {
        runtime.useClaudeAccounts(async () => accountsState([a, b], b.id))
        expect(await runtime.restartMcpStaleTerminals()).toEqual({ restarted: 1, skipped: 0 })
        expect(spawned.get(onA)).toBe("claude '--resume' 's-a'")
      } finally {
        cleanup()
      }
    })

    it('reads a restart note only while it still names the conversation being resumed', async () => {
      const b = managedAccount('account-b')
      const c = managedAccount('account-c')
      const newConversation = '66666666-6666-4666-8666-666666666601'
      const hookRow = '66666666-6666-4666-8666-666666666602'
      const launchSeeded = '66666666-6666-4666-8666-666666666603'
      const seededElsewhere = '66666666-6666-4666-8666-666666666604'
      const { runtime, spawned, rowsByPaneKey, cleanup } = setupRuntime({
        claudeManagedAccounts: [b, c],
        activeClaudeManagedAccountId: c.id,
        panes: [
          idlePane('pty-new', newConversation, 's-2', transcriptIn(c.managedAuthPath, 's-2')),
          idlePane('pty-hook', hookRow, 's-3', transcriptIn(c.managedAuthPath, 's-3')),
          idlePane('pty-seeded', launchSeeded, 's-4', transcriptIn(c.managedAuthPath, 's-4')),
          idlePane('pty-elsewhere', seededElsewhere, 's-5', transcriptIn(c.managedAuthPath, 's-5'))
        ]
      })
      // A launch-seeded row repeats the resumed conversation's old transcript, so its note stands.
      for (const leafId of [launchSeeded, seededElsewhere]) {
        const paneKey = `${TAB}:${leafId}`
        rowsByPaneKey.set(
          paneKey,
          rowsByPaneKey.get(paneKey)!.map((row) => ({ ...row, providerSessionOnly: true }))
        )
      }
      // Each was restarted onto B. The first and last panes have since moved to another
      // conversation; the second's own hook row has since named its folder.
      runtime.noteClaudeRestart('pty-new', 's-1', b.id)
      runtime.noteClaudeRestart('pty-hook', 's-3', b.id)
      runtime.noteClaudeRestart('pty-seeded', 's-4', b.id)
      runtime.noteClaudeRestart('pty-elsewhere', 's-1', b.id)
      try {
        runtime.useClaudeAccounts(async () => accountsState([b, c], c.id))
        expect(await runtime.restartMcpStaleTerminals()).toEqual({ restarted: 4, skipped: 0 })
        expect(spawned.get(newConversation)).toBe("claude '--resume' 's-2'")
        expect(spawned.get(hookRow)).toBe("claude '--resume' 's-3'")
        expect(spawned.get(launchSeeded)).toBe(
          `CLAUDE_CONFIG_DIR='${b.managedAuthPath}' claude '--resume' 's-4'`
        )
        expect(spawned.get(seededElsewhere)).toBe("claude '--resume' 's-5'")
      } finally {
        cleanup()
      }
    })

    it('still restarts every pane on the selected account when the account read fails', async () => {
      const a = managedAccount('account-a')
      const onA = '99999999-9999-4999-8999-999999999901'
      const codex = '99999999-9999-4999-8999-999999999902'
      const { runtime, stopped, spawned, cleanup } = setupRuntime({
        claudeManagedAccounts: [a],
        panes: [
          idlePane('pty-on-a', onA, 's-a', transcriptIn(a.managedAuthPath, 's-a')),
          idlePane('pty-codex', codex, 's-codex', transcriptIn(tempDir('codex-'), 's-c'), 'codex')
        ]
      })
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        runtime.useClaudeAccounts(async () => {
          throw new Error('unreadable')
        })
        expect(await runtime.restartMcpStaleTerminals()).toEqual({ restarted: 2, skipped: 0 })
        expect(stopped.sort()).toEqual(['pty-codex', 'pty-on-a'])
        expect(spawned.get(onA)).toBe("claude '--resume' 's-a'")
        expect(spawned.get(codex)).not.toContain('CLAUDE_CONFIG_DIR')
      } finally {
        cleanup()
      }
    })
  })

  it('bounds concurrent WSL transcript probes so large stale-pane fan-out cannot saturate the WSL FS gate', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const pendingProbes: (() => void)[] = []
    const probeSpy = vi
      .spyOn(hostReadableTranscriptPath, 'toHostReadableTranscriptPath')
      .mockImplementation(async (transcriptPath) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise<void>((resolve) => {
          pendingProbes.push(resolve)
        })
        inFlight -= 1
        return `\\\\wsl.localhost\\Ubuntu${transcriptPath.replaceAll('/', '\\')}`
      })

    const panes = Array.from({ length: 12 }, (_, index) => {
      const suffix = String(index + 1).padStart(2, '0')
      const leafId = `55555555-5555-4555-8555-5555555555${suffix}`
      return {
        ptyId: `pty-wsl-fanout-${suffix}`,
        leafId,
        isWsl: true,
        wslDistro: 'Ubuntu',
        rows: [
          makeRow(`${TAB}:${leafId}`, {
            state: 'done',
            providerSession: {
              key: 'session_id',
              id: `wsl-fanout-${suffix}`,
              transcriptPath: `/home/alice/.claude/projects/ws/session-${suffix}.jsonl`
            }
          })
        ]
      }
    })

    const { runtime, cleanup } = setupRuntime({ panes })
    try {
      const countPromise = runtime.countMcpStaleTerminals()
      let settled = false
      void countPromise.finally(() => {
        settled = true
      })
      // A full turn per step: the count reaches its next probe however many microtasks that takes.
      while (!settled) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        pendingProbes.shift()?.()
      }
      expect(await countPromise).toEqual({
        count: 12,
        restartable: 12,
        busy: 0
      })
      expect(probeSpy).toHaveBeenCalledTimes(12)
      expect(maxInFlight).toBe(2)
    } finally {
      cleanup()
    }
  })
})
