import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { createRootDispatch } from '../../orchestration/db/root-dispatch-test-fixture'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  partialRuntimeStore,
  storeFolderWorkspace
} from '../../construction/test-context/runtime-store-partial-fixture'
import { withDurableRuntimeStore } from '../../construction/test-context/runtime-durable-store-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'

const WORKSPACE = 'folder:ws'
const WORKER = {
  ptyId: 'pty-worker',
  tabId: 'tab-worker',
  leafId: '11111111-1111-4111-8111-111111111111',
  terminalHandle: 'term_worker'
}
const OTHER = {
  ptyId: 'pty-other',
  tabId: 'tab-other',
  leafId: '22222222-2222-4222-8222-222222222222',
  terminalHandle: 'term_other'
}
const HOOKLESS = {
  ptyId: 'pty-hookless',
  tabId: 'tab-hookless',
  leafId: '44444444-4444-4444-8444-444444444444',
  terminalHandle: 'term_hookless'
}
const CLEARED = {
  ptyId: 'pty-cleared',
  tabId: 'tab-cleared',
  leafId: '55555555-5555-4555-8555-555555555555',
  terminalHandle: 'term_cleared'
}
const PANES = [WORKER, HOOKLESS, CLEARED, OTHER]
const paneKeyOf = (pane: typeof WORKER) => `${pane.tabId}:${pane.leafId}`

let folder: string
let db: OrchestrationDb
afterEach(() => {
  vi.restoreAllMocks()
  db.close()
  rmSync(folder, { recursive: true, force: true })
})

/** Running Claude terminals on the outgoing account, each with its own conversation. */
function savedLayout(): WorkspaceSessionState {
  return {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKSPACE]: PANES.map((pane, sortOrder) => ({
        id: pane.tabId,
        ptyId: pane.ptyId,
        worktreeId: WORKSPACE,
        title: 'Terminal',
        customTitle: null,
        color: null,
        sortOrder,
        createdAt: 1
      }))
    },
    terminalLayoutsByTabId: Object.fromEntries(
      PANES.map((pane) => [
        pane.tabId,
        {
          root: { type: 'leaf' as const, leafId: pane.leafId },
          activeLeafId: pane.leafId,
          expandedLeafId: null,
          ptyIdsByLeafId: { [pane.leafId]: pane.ptyId }
        }
      ])
    ),
    sleepingAgentSessionsByPaneKey: Object.fromEntries(
      PANES.map((pane) => [
        paneKeyOf(pane),
        {
          paneKey: paneKeyOf(pane),
          tabId: pane.tabId,
          worktreeId: WORKSPACE,
          agent: 'claude' as const,
          providerSession: {
            key: 'session_id' as const,
            id: `conversation-${pane.ptyId}`,
            transcriptPath: `/home/user/.claude/projects/ws/conversation-${pane.ptyId}.jsonl`
          },
          prompt: '',
          state: 'working' as const,
          capturedAt: 1,
          updatedAt: 1
        }
      ])
    )
  }
}

it('moves a dispatched worker at its turn end, never mid-turn, when the account changes', async () => {
  folder = mkdtempSync(join(tmpdir(), 'orca-worker-turn-end-move-'))
  let session = savedLayout()
  // One worker's turn is known by its hook row, the others' only by their terminal titles.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal hook status payload fixture
  let row = {
    paneKey: paneKeyOf(WORKER),
    worktreeId: WORKSPACE,
    connectionId: null,
    agentType: 'claude',
    state: 'working',
    prompt: '',
    receivedAt: 1,
    stateStartedAt: 1,
    updatedAt: 1
  } as AgentStatusIpcPayload
  const hookRows = (paneKey: string) => (paneKey === row.paneKey ? [row] : [])
  const workspace = storeFolderWorkspace({ id: 'ws', projectGroupId: 'group', folderPath: folder })
  const runtime = new OrcaRuntimeService(
    withDurableRuntimeStore(
      partialRuntimeStore({
        getFolderWorkspaces: () => [workspace],
        getFolderWorkspace: () => workspace,
        getWorkspaceSession: () => session,
        setWorkspaceSession: (next: WorkspaceSessionState) => {
          session = next
        }
      })
    ),
    undefined,
    { getAgentStatusSnapshotForPane: hookRows }
  )
  db = new OrchestrationDb(':memory:')
  runtime.setOrchestrationDb(db)
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    // Each restart ends at its stop: only which pane is restarted, and when, is under test.
    stopAndWait: async () => false,
    getForegroundProcess: async () => 'claude'
  })
  for (const { ptyId, ...binding } of PANES) {
    registerBoundPty(runtime, ptyId, WORKSPACE, null, binding)
  }
  const run = db.createRun({
    objective: 'ship',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab-coordinator:33333333-3333-4333-8333-333333333333'
  })
  for (const worker of [WORKER, HOOKLESS, CLEARED]) {
    createRootDispatch(
      db,
      db.createTask({ spec: 'work', runId: run.id }).id,
      worker.terminalHandle,
      paneKeyOf(worker)
    )
  }
  let hookRowChanged = () => {}
  runtime.agentTransitions.attach({
    getStatusSnapshot: () => [row],
    getStatusSnapshotForPane: hookRows,
    subscribeStatusRowMutations: (listener) => {
      hookRowChanged = () => listener({ before: row, after: row })
      return () => {}
    }
  })
  const title = (pane: typeof WORKER, rawTitle: string, staleWorkingTitleClear = false) =>
    runtime.agentTransitions.noteTerminalSideEffects({
      ptyId: pane.ptyId,
      seq: 0,
      worktreeId: WORKSPACE,
      paneKey: paneKeyOf(pane),
      connectionId: null,
      facts: [{ kind: 'title', normalizedTitle: rawTitle, rawTitle, staleWorkingTitleClear }]
    })
  title(HOOKLESS, '⠂ Claude Code')
  // A title its timer cleared rests the pane without ending its turn, before the switch or after.
  title(CLEARED, '⠂ Claude Code')
  title(CLEARED, 'Claude Code', true)
  const accounts = { accounts: [], activeAccountId: 'next' }
  vi.spyOn(RuntimeAccountController.prototype, 'getClaudeAccountsSnapshot').mockReturnValue(
    accounts
  )
  const restart = vi.spyOn(runtime, 'restartAgentPaneInPlace')
  const restarts = () => restart.mock.calls.map(([ptyId]) => ptyId)

  const summary = await runtime.moveRunningClaudePanes({
    target: { runtime: 'host' },
    before: { state: accounts, accountId: null },
    after: { state: accounts, accountId: 'next' },
    runningSessions: 'restart'
  })

  expect(summary).toEqual({ restarting: 4, notMoved: 0 })
  // Restarts run in pane order, the workers' first: the other pane's proves all three were passed.
  await vi.waitFor(() => expect(restarts()).toContain(OTHER.ptyId))
  expect(restarts()).toEqual([OTHER.ptyId])

  title(HOOKLESS, 'Claude Code', true)
  row = { ...row, state: 'done', receivedAt: 2, stateStartedAt: 2, lastAssistantMessage: 'Done.' }
  hookRowChanged()
  await vi.waitFor(() => expect(restarts()).toContain(WORKER.ptyId))
  expect(restarts()).toEqual([OTHER.ptyId, WORKER.ptyId])

  for (const worker of [HOOKLESS, CLEARED]) {
    title(worker, '⠂ Claude Code')
    title(worker, '✳ Claude Code')
  }
  await vi.waitFor(() => expect(restarts()).toHaveLength(4))
  expect(restarts().slice(2)).toEqual([HOOKLESS.ptyId, CLEARED.ptyId])
})
