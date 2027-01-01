import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as processTableSnapshotReader from '#shared/process-observation/tables/process-table-snapshot-reader'
import * as windowsProcessTable from '../../../windows/windows-process-table'
import { OrcaRuntimeService } from '../../orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { AgentProviderSessionMetadata } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { syncCustomCliProcessConfigs } from '#shared/agent-status/process/custom-cli-process-registry'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import {
  committingSpawn,
  registerBoundPty
} from '../../terminal/layout/bind-first-pane.test-fixture'

const WORKSPACE = 'folder:ws'
const TAB = 'tab-1'
const LEAF = '11111111-1111-4111-8111-111111111111'
const RUNNING = 'pty-relaunched'
const BEFORE = 'pty-before-relaunch'
const savedTab: TerminalTab = {
  id: TAB,
  ptyId: BEFORE,
  worktreeId: WORKSPACE,
  title: 'Terminal',
  customTitle: null,
  color: null,
  sortOrder: 0,
  createdAt: 1
}

let folder: string
afterEach(() => {
  vi.useRealTimers()
  syncCustomCliProcessConfigs([])
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

const providerSession: AgentProviderSessionMetadata = {
  key: 'session_id',
  id: 'conversation',
  transcriptPath: '/home/user/.claude/projects/ws/conversation.jsonl'
}

function savedLayout(savedPtyId: string, savedTabs: TerminalTab[]): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: { [WORKSPACE]: savedTabs },
    terminalLayoutsByTabId: {
      [TAB]: {
        root: { type: 'leaf', leafId: LEAF },
        activeLeafId: LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [LEAF]: savedPtyId }
      }
    },
    sleepingAgentSessionsByPaneKey: {
      [`${TAB}:${LEAF}`]: {
        paneKey: `${TAB}:${LEAF}`,
        tabId: TAB,
        worktreeId: WORKSPACE,
        agent: 'claude',
        providerSession,
        prompt: '',
        state: 'working',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  }
}

/** The agent's terminal starts bound to its pane, then the saved layout changes under it. */
function runtimeWithSavedLayout(savedPtyId: string, savedTabs: TerminalTab[]) {
  folder = mkdtempSync(join(tmpdir(), 'orca-restart-in-place-'))
  let session = savedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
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
      parts: {
        sessionSnapshots: {
          setWorkspaceSession: (next: WorkspaceSessionState) => {
            session = next
          }
        }
      }
    })
  )
  const runtime = new OrcaRuntimeService(store)
  const stopped: string[] = []
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async (ptyId: string) => {
      stopped.push(ptyId)
      return true
    },
    getForegroundProcess: async () => 'claude'
  })
  registerBoundPty(runtime, RUNNING, WORKSPACE, null, { tabId: TAB, leafId: LEAF })
  session = savedLayout(savedPtyId, savedTabs)
  return { runtime, stopped, store }
}

const codexRestartSpec = {
  agent: 'codex' as const,
  providerSession: {
    key: 'session_id' as const,
    id: '019b-codex-thread',
    transcriptPath: '/home/user/.codex/sessions/2026/12/08/rollout-019b-codex-thread.jsonl'
  },
  useSelectedAccount: true as const
}

it('reports stop_failed when stopAndWait fails inside Codex account-restart prep, and create_failed on post-stop throw', async () => {
  const { runtime: rt1 } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  rt1.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => false,
    prepareCodexAccountRestart: async ({ stop }) => {
      await stop()
      return { release: () => {} }
    },
    getForegroundProcess: async () => 'codex'
  })
  expect(await rt1.parts.restarts.restartAgentPaneInPlace(RUNNING, codexRestartSpec)).toEqual({
    ok: false,
    reason: 'stop_failed'
  })

  const { runtime: rt2 } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  rt2.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    stopAndWait: async () => true,
    prepareCodexAccountRestart: async ({ stop }) => {
      await stop()
      throw new Error('post_stop_prep_failed')
    },
    getForegroundProcess: async () => 'codex'
  })
  expect(await rt2.parts.restarts.restartAgentPaneInPlace(RUNNING, codexRestartSpec)).toEqual({
    ok: false,
    reason: 'create_failed'
  })
})

const pane = { worktreeId: WORKSPACE, tabId: TAB, leafId: LEAF }

it.each(['bound', 'failed', 'sleep', 'slept'])(
  'shares one replacement with concurrent opens (%s)',
  async (outcome) => {
    const succeeds = outcome !== 'failed'
    const { runtime } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
    if (outcome === 'sleep' || outcome === 'slept') {
      const { mobileTerminals } = runtime.parts
      const create = mobileTerminals.createRuntimeOwnedMobileSessionTerminal.bind(mobileTerminals)
      mobileTerminals.createRuntimeOwnedMobileSessionTerminal = async (...args) => {
        const result = await create(...args)
        runtime.parts.ptyHost.markPtyStopRequested('replacement')
        if (outcome === 'slept') {
          await runtime.parts.exits.onPtyExit('replacement', 0, undefined, {
            hostExitConfirmed: true
          })
        }
        return result
      }
    }
    const spawns: (string | undefined)[] = []
    const opens: ReturnType<typeof runtime.parts.restoredPanes.ensureRestoredPaneStarted>[] = []
    const views: ReturnType<typeof runtime.parts.mobileTerminals.settledPaneForAttach>[] = []
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      stopAndWait: async (id) => {
        runtime.parts.ptyHost.markPtyStopRequested(id)
        await runtime.parts.exits.onPtyExit(id, 0, undefined, {
          providerExitObserved: true,
          hostExitConfirmed: true
        })
        opens.push(
          runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane, { byLayoutCommand: true }),
          runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane)
        )
        for (const open of opens) {
          void open.catch(() => {})
        }
        views.push(
          runtime.parts.mobileTerminals.settledPaneForAttach(pane),
          runtime.parts.mobileTerminals.settledPaneForAttach(pane)
        )
        return true
      },
      spawn: committingSpawn(runtime, async (args) => {
        spawns.push(args.sessionId)
        if (!succeeds || args.sessionId === RUNNING) {
          throw new Error('spawn failed')
        }
        return { id: 'replacement' }
      })
    })
    const result = await runtime.parts.restarts.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession
    })
    const attached = await Promise.all(views)
    const joined = await Promise.all(opens)
    expect(spawns).toHaveLength(1)
    expect(spawns[0]).not.toBe(RUNNING)
    if (outcome === 'sleep' || outcome === 'slept') {
      expect(result).toEqual({ ok: false, reason: 'create_failed' })
      expect(joined).toEqual([null, null])
      const absent = outcome === 'slept' ? null : undefined
      expect(attached.map((view) => view.ptyId)).toEqual([absent, absent])
    } else if (succeeds) {
      expect(result).toMatchObject({ ok: true, ptyId: 'replacement' })
      expect(joined.map((pty) => pty?.id)).toEqual(['replacement', 'replacement'])
      expect(attached.map((view) => view.ptyId)).toEqual(['replacement', 'replacement'])
      expect(await runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane)).toEqual({
        id: 'replacement'
      })
      expect(spawns).toHaveLength(1)
    } else {
      expect(result).toEqual({ ok: false, reason: 'create_failed' })
      expect(joined).toEqual([null, null])
      expect(attached).toMatchObject([
        { consumed: false, resumable: true },
        { consumed: false, resumable: true }
      ])
    }
  }
)

it('does not stop a new process registered on the same terminal during checks', async () => {
  const { runtime, stopped } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const record = runtime.parts.records.ptysById.get(RUNNING)!
  const result = await runtime.parts.restarts.restartAgentPaneInPlace(
    RUNNING,
    { agent: 'claude', providerSession },
    () => {
      Object.assign(record, { incarnationId: 'successor' })
      return true
    }
  )
  expect(stopped).toEqual([])
  expect(result).toEqual({ ok: false, reason: 'not_local' })
})

it('refuses to stop a Claude terminal while its prompt editor is open with unsent_input and restarts after close', async () => {
  const { runtime, stopped } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  runtime.parts.ptyHost.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    listProcesses: async () => [{ id: RUNNING, rootProcessId: 100, cwd: '', title: '' }],
    stopAndWait: async (id) => {
      stopped.push(id)
      runtime.parts.ptyHost.markPtyStopRequested(id)
      await runtime.parts.exits.onPtyExit(id, 0, undefined, {
        providerExitObserved: true,
        hostExitConfirmed: true
      })
      return true
    },
    spawn: committingSpawn(runtime, async () => ({ id: 'replacement' }))
  })
  let editorOpen = true
  const editorCommand =
    'vim /tmp/claude-host-1000/claude-prompt-b13d535c-ee18-49fd-a965-55c41519b6b2.md -c startinsert'
  const rows = () => [
    { pid: 100, ppid: 1, stat: 'S', command: 'zsh' },
    { pid: 200, ppid: 100, stat: 'S', command: 'claude' },
    ...(editorOpen ? [{ pid: 300, ppid: 200, stat: 'S', command: editorCommand }] : [])
  ]
  vi.spyOn(windowsProcessTable, 'readWindowsProcessTableFresh').mockImplementation(async () =>
    rows().map((row) => ({ ...row, name: '' }))
  )
  vi.spyOn(processTableSnapshotReader, 'getFreshShellForegroundSnapshot').mockImplementation(
    async () => rows()
  )

  expect(
    await runtime.parts.restarts.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession
    })
  ).toEqual({ ok: false, reason: 'unsent_input' })
  expect(stopped).toEqual([])

  editorOpen = false
  expect(
    await runtime.parts.restarts.restartAgentPaneInPlace(RUNNING, {
      agent: 'claude',
      providerSession
    })
  ).toMatchObject({ ok: true, ptyId: 'replacement' })
  expect(stopped).toEqual([RUNNING])
})

it('restarts a custom Claude agent that outlived the app on its own login, never on the default one', async () => {
  const { runtime, store } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const pty = runtime.parts.records.ptysById.get(RUNNING)!
  const saved = store.getWorkspaceSession().sleepingAgentSessionsByPaneKey![`${TAB}:${LEAF}`]!
  const resolve = () =>
    runtime.parts.launches.paneRestartCommands.resolve(pty, { agent: 'claude', providerSession })
  expect(pty.launchConfig ?? null).toBeNull()

  const plain = await resolve()
  expect(plain?.command).toContain('claude')
  expect(plain?.env?.CLAUDE_CONFIG_DIR).toBeUndefined()

  saved.launchConfig = { agentArgs: '', agentEnv: { ORCA_CUSTOM_CLI_AGENT_ID: 'claude-work' } }
  expect(await resolve()).toBeNull()

  syncCustomCliProcessConfigs([
    {
      id: 'claude-work',
      name: 'Claude work',
      command: 'claude-work',
      args: [],
      env: { CLAUDE_CONFIG_DIR: '/home/user/.claude-work' },
      hookPreset: 'claude-hooks'
    }
  ])
  const custom = await resolve()
  expect(custom?.command).toMatch(/^claude-work .*--resume/)
  expect(custom?.command).toContain('conversation')
  expect(custom?.env).toMatchObject({
    CLAUDE_CONFIG_DIR: '/home/user/.claude-work',
    ORCA_CUSTOM_CLI_AGENT_ID: 'claude-work'
  })
})

it('resumes a custom Claude agent that only its status row names with its own arguments and environment', async () => {
  const { runtime, store } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const pty = runtime.parts.records.ptysById.get(RUNNING)!
  const paneKey = `${TAB}:${LEAF}`
  delete store.getWorkspaceSession().sleepingAgentSessionsByPaneKey![paneKey]
  expect(pty.launchConfig ?? null).toBeNull()
  syncCustomCliProcessConfigs([
    {
      id: 'claude-opus',
      name: 'Claude Opus',
      command: 'claude',
      args: ['--model', 'opus'],
      env: { FOO: 'bar' },
      hookPreset: 'claude-hooks'
    }
  ])
  vi.spyOn(runtime.parts.agents, 'getAgentStatusRowsForPane').mockImplementation((key) =>
    key === paneKey
      ? [
          {
            state: 'done',
            prompt: '',
            agentType: 'claude-opus',
            paneKey,
            connectionId: null,
            receivedAt: 1,
            stateStartedAt: 1,
            providerSession
          }
        ]
      : []
  )

  const resumed = await runtime.parts.launches.paneRestartCommands.resolve(pty, {
    agent: 'claude',
    providerSession
  })
  expect(resumed?.command).toMatch(/^claude .*--model.*opus.*--resume.*conversation/)
  expect(resumed?.env).toMatchObject({ FOO: 'bar', ORCA_CUSTOM_CLI_AGENT_ID: 'claude-opus' })
})

it('restarts only the saved conversation with its copy after the pane outlives the app', async () => {
  const { runtime, store } = runtimeWithSavedLayout(RUNNING, [{ ...savedTab, ptyId: RUNNING }])
  const pty = runtime.parts.records.ptysById.get(RUNNING)!
  const saved = store.getWorkspaceSession().sleepingAgentSessionsByPaneKey![`${TAB}:${LEAF}`]!
  saved.launchConfig = {
    agentCopy: 'claude.work',
    agentArgs: '',
    agentEnv: { CLAUDE_CONFIG_DIR: join(folder, 'work') }
  }
  const resolve = (id: string) =>
    runtime.parts.launches.paneRestartCommands.resolve(pty, {
      agent: 'claude',
      providerSession: { key: 'session_id', id }
    })
  const settings = store.getSettings()
  const getSettings = vi.spyOn(store, 'getSettings').mockReturnValue({
    ...settings,
    agentCopies: [{ agent: 'claude', id: 'claude.work', name: 'Work', disabled: true }]
  })
  expect(await resolve('conversation')).toMatchObject({
    launchConfig: { agentCopy: 'claude.work' },
    env: { CLAUDE_CONFIG_DIR: join(folder, 'work') }
  })
  const other = await resolve('another')
  expect(other?.command).toContain('another')
  expect(other?.env?.CLAUDE_CONFIG_DIR).toBeUndefined()

  getSettings.mockRestore()
  expect(await resolve('conversation')).toBeNull()
})
