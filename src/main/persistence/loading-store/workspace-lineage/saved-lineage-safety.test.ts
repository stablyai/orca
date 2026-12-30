import { fixture as delayedStore } from '../profile-writing/profile-state-delayed-authority-fixture'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultPersistedState } from '#shared/orca-profiles/constants'
import { composeWorktreeId } from '#shared/worktree/id'
import { worktreeWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { toWorkspaceLineageRow } from '#shared/worktree/lineage/worktree-lineage-workspace-row'
import type { WorktreeLineage } from '#shared/worktree/lineage-types'
import {
  closeTestStores,
  createStore,
  testState,
  writeDataFile
} from '../../persistence-test-harness'
import { OrchestrationDb } from '../../../runtime/orchestration/db/orchestration-db'
import { assertNoLiveChildWorkerForRuntime } from '../../../runtime/workspaces/removal/live-child-worker-refusal'
import {
  EMPTY_TAIL_LINE_RING,
  EMPTY_TRANSCRIPT_LINE_RING
} from '../../../runtime/terminal/output/tail/terminal-line-ring'
import type { RuntimePtyWorktreeRecord } from '../../../runtime/terminal/records/runtime-terminal-state-records'

const child = composeWorktreeId('child', '/tmp/child')
const parent = composeWorktreeId('parent', '/tmp/parent')
const edge: WorktreeLineage = {
  worktreeId: child,
  worktreeInstanceId: 'instance-child',
  parentWorktreeId: parent,
  parentWorktreeInstanceId: 'instance-parent',
  origin: 'manual',
  capture: { source: 'manual-action', confidence: 'explicit' },
  createdAt: 1
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-hidden-link-'))
})
afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

function savedLinks(worktree: WorktreeLineage | null, workspace?: WorktreeLineage) {
  const state = getDefaultPersistedState(testState.dir)
  writeDataFile({
    ...state,
    settings: { ...state.settings, workspaceLineagePolicy: 'same-project' },
    worktreeLineageById: { [child]: worktree },
    workspaceLineageByChildKey: workspace
      ? { [worktreeWorkspaceKey(child)]: toWorkspaceLineageRow(workspace) }
      : {}
  })
  return createStore()
}

it('omits a null legacy row from bulk projection without rewriting it', () => {
  const store = savedLinks(null)
  expect(store.getAllWorktreeLineage()).toEqual({})
  expect(store.parts.metadata.getLineageForPruning().worktreeLineage[child]).toBeNull()
})

it.each([false, true])(
  'blocks removal behind a hidden connected worker (mirrored %s)',
  (mirror) => {
    const store = savedLinks(edge, mirror ? edge : undefined)
    expect(store.getWorktreeLineage(child)).toBeUndefined()
    const db = new OrchestrationDb(':memory:')
    try {
      db.db.exec(`
      CREATE TEMP TABLE dispatch_contexts AS SELECT 'dispatch' id, 'task' task_id, NULL process_incarnation;
      CREATE TEMP TABLE worker_dispatches(dispatch_id, worktree_id, agent_terminal_handle, state);
    `)
      db.db
        .prepare("INSERT INTO worker_dispatches VALUES ('dispatch', ?, 'terminal', 'ready')")
        .run(child)
      const check = () =>
        assertNoLiveChildWorkerForRuntime(
          store,
          [makePty('pty')],
          () => ['terminal'],
          new Map(),
          () => db,
          parent
        )
      expect(check).toThrow('has a running worker')
      db.db.exec("UPDATE worker_dispatches SET state = 'stopped'")
      expect(check).not.toThrow()
    } finally {
      db.close()
    }
  }
)

function makePty(ptyId: string): RuntimePtyWorktreeRecord {
  return {
    ptyId,
    incarnationId: null,
    worktreeId: child,
    connectionId: null,
    runtimeSessionOwned: false,
    isWsl: null,
    wslDistro: null,
    launchConfig: null,
    launchToken: null,
    launchIncarnationId: null,
    launchAgent: null,
    launchCommandAgent: null,
    agentSessionOwners: [],
    foregroundAgent: null,
    connected: true,
    disconnectedAt: null,
    lastExitCode: null,
    lastExitCause: null,
    lastAgentStatus: null,
    lastAgentStatusObservedLive: false,
    lastAgentStatusStartedAtEpochMs: null,
    lastAgentStatusRichInvalidatedAtEpochMs: null,
    lastOscTitle: null,
    lastOscTitleAt: null,
    lastOscTitleEpochMs: null,
    managementTitle: null,
    managementTitleAt: null,
    controllerTitle: null,
    title: null,
    titleUpdatedAt: null,
    lastOutputAt: null,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailTranscriptBuffer: EMPTY_TRANSCRIPT_LINE_RING,
    tailTranscriptChars: 0,
    tailPartialLine: '',
    tailPendingAnsi: '',
    tailRedrawCursor: null,
    tailTruncated: false,
    tailLinesTotal: 0,
    tailPreview: '',
    waitBlockedAt: null
  }
}

it('does not admit a competing reparent while a relaxation is waiting on disk', async () => {
  const { store, authority } = await delayedStore(undefined, {
    workspaceLineagePolicy: 'same-project'
  })
  const gate = authority.pause()
  authority.failNextWrite()
  const save = store.updateSettingsAndFlush({ workspaceLineagePolicy: 'any-project' })
  await gate.started.promise
  const write = () =>
    store.setWorktreeLineage(hostWorktreeTarget({ id: child, hostId: 'local' }), edge)
  try {
    expect.soft(store.getSettings().workspaceLineagePolicy).toBe('same-project')
    expect.soft(write).toThrow('same confirmed project')
  } finally {
    gate.finish.resolve()
    await expect(save).rejects.toThrow('profile_state_write_failed')
  }
  expect(store.parts.metadata.getLineageForPruning().worktreeLineage[child]).toBeUndefined()
  await store.updateSettingsAndFlush({ workspaceLineagePolicy: 'any-project' })
  expect(write()).toEqual(edge)
})
