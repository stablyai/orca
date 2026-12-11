// A moved project's chats survive its retained row's removal and the next load's residue sweep.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  MOVED_REPO_PATH,
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo, worktreeMeta } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { loadWslMoveFence } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

const HOST = 'runtime:wsl-ubuntu'
const HOST_WORKTREE_ID = 'repo-1::/home/dev/repo-1'

function chatTab(worktreeId: string): Tab {
  return {
    id: `chat-${worktreeId.length}`,
    entityId: 'session-1',
    groupId: 'group-1',
    worktreeId,
    contentType: 'agent-session',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

function sessionWith(base: WorkspaceSessionState, worktreeId: string): WorkspaceSessionState {
  return { ...base, unifiedTabs: { [worktreeId]: [chatTab(worktreeId)] } }
}

/** The real profile shape: the local chats in workspaceSession, the host's own tabs in its partition. */
function profile(withRetainedRow: boolean, withHostPartition = true): string {
  const state = JSON.parse(emptyTerminalSessionProfile())
  return JSON.stringify({
    ...state,
    repos: withRetainedRow ? [repo('repo-1', MOVED_REPO_PATH)] : [],
    worktreeMeta: { [MOVED_REPO_WORKTREE_ID]: worktreeMeta('moved') },
    workspaceSession: sessionWith(state.workspaceSession, MOVED_REPO_WORKTREE_ID),
    // A paired host's saved partition alone keeps its repo ids from the sweep; one never opened has none.
    workspaceSessionsByHostId: withHostPartition
      ? { [HOST]: sessionWith(state.workspaceSession, HOST_WORKTREE_ID) }
      : {}
  })
}

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  vi.restoreAllMocks()
})

async function setUp(options: { unreadableJournal?: boolean } = {}) {
  const seeded = await seedRecordedWslMove()
  cleanups.push(seeded.cleanup)
  if (options.unreadableJournal) {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    writeFileSync(join(seeded.userDataPath, 'orcad-migration-cutovers-wsl', 'corrupt.json'), '{')
    loadWslMoveFence(seeded.userDataPath)
  }
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-chat-removal-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  cleanups.push(closeTrackedTopologyStores)
  return dir
}

describe.each([
  ['a readable journal', false],
  ['an unreadable journal', true]
])("a moved project's chats with %s", (_label, unreadableJournal) => {
  it('survive the load sweep once the retained row is gone', async () => {
    const store = await openTopologyStore(await setUp({ unreadableJournal }), profile(false, false))

    // The sweep never counts the moved repo as deregistered, so none of its state goes.
    expect(store.getWorktreeMeta(MOVED_REPO_WORKTREE_ID)?.displayName).toBe('moved')
    expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
  })

  it('survive removing the retained row', async () => {
    const store = await openTopologyStore(await setUp({ unreadableJournal }), profile(true))

    store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })

    expect(store.getRepos()).toEqual([])
    expect(store.getWorkspaceSession().unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
    expect(store.getWorkspaceSession(HOST).unifiedTabs?.[HOST_WORKTREE_ID]).toHaveLength(1)
  })
})
