import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAppEnvironment, setAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  ClaudeManagedAccount,
  ClaudeRateLimitAccountsState
} from '#shared/agent-accounts/managed-account-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../runtime/construction/test-context/runtime-durable-store-fixture'
import {
  committingSpawn,
  withBoundPane
} from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import { CODEX_ASYNC_QUESTION_TOOL } from '#shared/native-chat/input/questions/codex-async-question-input'
import { isUnsavedClaudeProfileFolder } from '../../runtime/session-lifecycle/projection/mcp-stale-terminal-pane-state'
import { terminalMcpPanes } from './terminal-mcp-panes'
import * as terminalMcpLaunch from './terminal-mcp-launch'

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
    const pty = this.parts.records.ptysById.get(ptyId)
    if (pty) {
      pty.launchAgent = agent
      if (isWsl) {
        this.parts.records.terminalIdentity.setPtyIsWsl(pty, true)
      }
      if (wslDistro !== undefined) {
        this.parts.records.terminalIdentity.setPtyWslDistro(pty, wslDistro)
      }
    }
  }

  getAgentTeams() {
    return this.parts.orchestration.claudeAgentTeams
  }

  useClaudeAccounts(read: () => Promise<ClaudeRateLimitAccountsState>) {
    return vi.spyOn(this.parts.host.accounts, 'readClaudeAccountsAsync').mockImplementation(read)
  }

  noteClaudeRestart(ptyId: string, sessionId: string, accountId: string) {
    this.parts.usageLimits['paneMoves'].claude.restartedPanes.set(ptyId, {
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
  const rowsByPaneKey = new Map<string, AgentStatusIpcPayload[]>()
  let session: WorkspaceSessionState = getDefaultWorkspaceSession()

  for (const spec of args.panes) {
    const tabId = spec.tabId ?? TAB
    session = withBoundPane(session, {
      worktreeId: WORKSPACE,
      tabId,
      leafId: spec.leafId,
      ptyId: spec.ptyId
    })
    rowsByPaneKey.set(`${tabId}:${spec.leafId}`, spec.rows ?? [])
  }

  const workspace = storeFolderWorkspace({
    id: 'ws',
    projectGroupId: 'group',
    folderPath: folder
  })
  const store = withDurableRuntimeStore(
    partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getFolderWorkspaces: () => [workspace],
      getFolderWorkspace: () => workspace,
      getWorkspaceSession: () => session,
      getWorkspaceSessionHostIds: () => ['local'],
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next) => {
            session = next
          }
        }
      },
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
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    spawn: committingSpawn(runtime, async ({ leafId, command }) => {
      spawned.set(leafId, command)
      return { id: `pty-new-${spawned.size}` }
    }),
    getForegroundProcess: async (ptyId: string) =>
      args.panes.find((pane) => pane.ptyId === ptyId)?.agent ?? 'claude'
  })
  const recordedIds: string[] = []
  for (const spec of args.panes) {
    const tabId = spec.tabId ?? TAB
    runtime.parts.registry.registerPty(spec.ptyId, WORKSPACE, null, {
      tabId,
      leafId: spec.leafId,
      ...(spec.terminalHandle ? { terminalHandle: spec.terminalHandle } : {})
    })
    if (spec.savedPtyId && spec.savedPtyId !== spec.ptyId) {
      session = withBoundPane(session, {
        worktreeId: WORKSPACE,
        tabId,
        leafId: spec.leafId,
        ptyId: spec.savedPtyId
      })
    }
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
    const { runtime, cleanup, rowsByPaneKey } = setupRuntime({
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
      const stale = await runtime.parts.usageLimits.mcpStaleTerminals.count()
      expect(stale).toMatchObject({ count: 7, restartable: 1, busy: 6 })
      expect(stale.panes.slice(0, 2)).toEqual([
        {
          worktreeId: WORKSPACE,
          tabId: TAB,
          leafId: '11111111-1111-4111-8111-111111111101',
          agent: 'claude',
          busy: false
        },
        {
          worktreeId: WORKSPACE,
          tabId: TAB,
          leafId: '11111111-1111-4111-8111-111111111102',
          agent: 'claude',
          busy: true
        }
      ])
      const key = `${TAB}:11111111-1111-4111-8111-111111111102`
      rowsByPaneKey.set(key, [makeRow(key, { restoredUnconfirmed: true })])
      expect((await runtime.parts.usageLimits.mcpStaleTerminals.count()).panes[1]?.busy).toBeNull()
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
      const { restarts } = runtime.parts
      const originalRestart = restarts.restartAgentPaneInPlace.bind(restarts)
      vi.spyOn(restarts, 'restartAgentPaneInPlace').mockImplementation(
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
      const outcome = await runtime.parts.usageLimits.mcpStaleTerminals.restartIdle()
      expect(outcome).toEqual({ restarted: 0, skipped: 1 })
      expect(stopped).toEqual([])
    } finally {
      cleanup()
    }
  })

  it('leaves a terminal in an unsaved Orca account home running while restarting an external folder as today', async () => {
    const userData = getAppEnvironment().getPath('userData')
    const unsavedProfileHome = join(userData, 'claude-profiles', 'removed-acct', 'home')
    const externalHome = join(
      tempDir('mcp-stale-external-'),
      'claude-profiles',
      'removed-acct',
      'home'
    )
    const unsavedTranscript = join(unsavedProfileHome, 'projects', 'repo', 's-removed.jsonl')
    const externalTranscript = join(externalHome, 'projects', 'repo', 's-external.jsonl')
    for (const file of [unsavedTranscript, externalTranscript]) {
      mkdirSync(join(file, '..'), { recursive: true })
      writeFileSync(file, '{}\n')
    }
    const savedAcct: ClaudeManagedAccount = {
      id: 'saved-b',
      email: 'b@example.com',
      managedAuthPath: join(userData, 'claude-profiles', 'saved-b', 'home'),
      managedAuthRuntime: 'host',
      authMethod: 'subscription-oauth',
      createdAt: 1,
      updatedAt: 1,
      lastAuthenticatedAt: 1
    }
    const unsavedLeaf = '55555555-5555-4555-8555-555555555501'
    const externalLeaf = '55555555-5555-4555-8555-555555555502'
    const { runtime, stopped, spawned, cleanup } = setupRuntime({
      claudeManagedAccounts: [savedAcct],
      activeClaudeManagedAccountId: savedAcct.id,
      panes: [
        {
          ptyId: 'pty-unsaved-profile',
          leafId: unsavedLeaf,
          rows: [
            makeRow(`${TAB}:${unsavedLeaf}`, {
              state: 'done',
              providerSession: {
                key: 'session_id',
                id: 's-removed',
                transcriptPath: unsavedTranscript
              }
            })
          ]
        },
        {
          ptyId: 'pty-external-lookalike',
          leafId: externalLeaf,
          rows: [
            makeRow(`${TAB}:${externalLeaf}`, {
              state: 'done',
              providerSession: {
                key: 'session_id',
                id: 's-external',
                transcriptPath: externalTranscript
              }
            })
          ]
        }
      ]
    })
    runtime.useClaudeAccounts(async () => ({
      accounts: [{ ...savedAcct, home: savedAcct.managedAuthPath }],
      activeAccountId: savedAcct.id,
      systemDefaultHome: tempDir('mcp-stale-sysdefault-')
    }))
    try {
      expect(await runtime.parts.usageLimits.mcpStaleTerminals.count()).toMatchObject({
        count: 2,
        restartable: 1,
        busy: 0
      })
      expect(await runtime.parts.usageLimits.mcpStaleTerminals.restartIdle()).toEqual({
        restarted: 1,
        skipped: 1
      })
      expect(stopped).toEqual(['pty-external-lookalike'])
      if (process.platform !== 'win32') {
        expect(spawned.get(externalLeaf)).toContain(externalHome)
      }
      // A WSL row before a host row (exact or different case on Windows) never hides the host row.
      const wslUpper = {
        ...savedAcct,
        id: 'ABC',
        managedAuthRuntime: 'wsl' as const,
        wslDistro: 'Ubuntu'
      }
      const wslLower = { ...wslUpper, id: 'abc' }
      const hostLower = { ...savedAcct, id: 'abc', managedAuthRuntime: 'host' as const }
      expect(
        isUnsavedClaudeProfileFolder(
          { key: 'session_id', id: 's' },
          { session: { id: 's' }, accountId: 'abc' },
          [wslUpper, wslLower, hostLower]
        )
      ).toBe(false)
    } finally {
      cleanup()
    }
  })

  it('excludes shared Claude viewers from stale MCP notices while keeping duplicate protection, pre-stop refusal, ordinary Claude, and shared Codex', async () => {
    const dir = tempDir('mcp-stale-shared-')
    const pane = (ptyId: string, leaf: string, id: string, agent?: 'codex', shared?: true) => {
      const leafId = `66666666-6666-4666-8666-6666666666${leaf}`
      const transcriptPath = join(dir, `${ptyId}.jsonl`)
      writeFileSync(transcriptPath, '{}\n')
      const providerSession = { key: 'session_id' as const, id, transcriptPath }
      const row = makeRow(`${TAB}:${leafId}`, {
        agentType: agent ?? 'claude',
        ...(shared ? { executionHost: 'shared' as const } : {}),
        providerSession
      })
      return { ptyId, leafId, agent, providerSession, rows: [row] }
    }
    const soloSpec = pane('pty-shared-solo', '01', 's-shared', undefined, true)
    const solo = setupRuntime({ panes: [soloSpec] })
    try {
      const { mcpStaleTerminals } = solo.runtime.parts.usageLimits
      expect(await mcpStaleTerminals.count()).toEqual({
        count: 0,
        restartable: 0,
        busy: 0,
        panes: []
      })
      const res = await solo.runtime.parts.restarts.restartAgentPaneInPlace('pty-shared-solo', {
        agent: 'claude',
        providerSession: soloSpec.providerSession
      })
      expect(res).toEqual({ ok: false, reason: 'shared_session' })
    } finally {
      solo.cleanup()
    }

    const mix = setupRuntime({
      panes: [
        pane('pty-shared-claude', '02', 's-shared', undefined, true),
        pane('pty-own-claude', '03', 's-own'),
        pane('pty-dup-claude', '04', 's-shared'),
        pane('pty-shared-codex', '05', 's-codex', 'codex', true)
      ]
    })
    try {
      const { mcpStaleTerminals } = mix.runtime.parts.usageLimits
      const stale = await mcpStaleTerminals.count()
      expect(stale).toMatchObject({ count: 3, restartable: 2, busy: 0 })
      expect(stale.panes.map((pane) => pane.leafId)).toEqual([
        '66666666-6666-4666-8666-666666666603',
        '66666666-6666-4666-8666-666666666604',
        '66666666-6666-4666-8666-666666666605'
      ])
      expect(await mcpStaleTerminals.restartIdle()).toEqual({ restarted: 2, skipped: 1 })
      expect([...mix.stopped].sort()).toEqual(['pty-own-claude', 'pty-shared-codex'])
    } finally {
      mix.cleanup()
    }

    const race = pane('pty-turns-shared', '06', 's-race')
    const raceCtx = setupRuntime({ panes: [race] })
    try {
      vi.spyOn(terminalMcpLaunch, 'currentTerminalMcpFingerprints').mockImplementationOnce(
        async (panes) => {
          raceCtx.rowsByPaneKey.set(`${TAB}:${race.leafId}`, [
            makeRow(`${TAB}:${race.leafId}`, {
              executionHost: 'shared',
              providerSession: race.providerSession
            })
          ])
          return new Map(panes.map((p) => [p, 'new-fingerprint']))
        }
      )
      expect(await raceCtx.runtime.parts.usageLimits.mcpStaleTerminals.count()).toEqual({
        panes: [],
        count: 0,
        restartable: 0,
        busy: 0
      })
    } finally {
      raceCtx.cleanup()
    }
  })
})
