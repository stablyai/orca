// Removing a project this desktop owns leaves a paired server's state for the same repo id alone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { repo, worktreeMeta } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { rememberWslMovedChatRecord } from '../../moving-wsl-projects/desktop-state/wsl-moved-chat-record-lookup'
import { loadWslMoveFence } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  openTopologyStore
} from '../../terminal-topology/testing/terminal-topology-profile-fixture'

const HOST = 'runtime:env-1'
const LOCAL_WORKTREE_ID = 'repo-1::/home/dev/repo-1'
const SERVER_WORKTREE_ID = 'repo-1::/srv/repo-1'

function sessionWith(base: WorkspaceSessionState, worktreeId: string): WorkspaceSessionState {
  const tab: Tab = {
    id: `chat-${worktreeId}`,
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
  return {
    ...base,
    unifiedTabs: { [worktreeId]: [tab] },
    lastVisitedAtByWorktreeId: { [worktreeId]: 1 }
  }
}

function profile(): string {
  const state = JSON.parse(emptyTerminalSessionProfile())
  return JSON.stringify({
    ...state,
    repos: [repo('repo-1', '/home/dev/repo-1')],
    worktreeMeta: {
      [LOCAL_WORKTREE_ID]: worktreeMeta('local'),
      [SERVER_WORKTREE_ID]: { ...worktreeMeta('server'), hostId: HOST }
    },
    workspaceSession: sessionWith(state.workspaceSession, LOCAL_WORKTREE_ID),
    workspaceSessionsByHostId: { [HOST]: sessionWith(state.workspaceSession, SERVER_WORKTREE_ID) }
  })
}

let directory = ''
afterEach(async () => {
  await closeTrackedTopologyStores()
  rmSync(directory, { recursive: true, force: true })
})

it("keeps a paired server's state when the local project with the same repo id is removed", async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-paired-removal-'))
  // Unread, the WSL move records spare every repo; startup reads both before anything is removed.
  loadWslMoveFence(directory)
  rememberWslMovedChatRecord([])
  const store = await openTopologyStore(directory, profile())

  store.removeProjectForHost({ id: 'repo-1', executionHostId: 'local' })

  expect(store.getWorktreeMeta(LOCAL_WORKTREE_ID)).toBeUndefined()
  expect(store.getWorkspaceSession().unifiedTabs?.[LOCAL_WORKTREE_ID]).toBeUndefined()
  expect(store.getWorktreeMeta(SERVER_WORKTREE_ID)?.displayName).toBe('server')
  expect(store.getWorkspaceSession(HOST).unifiedTabs?.[SERVER_WORKTREE_ID]).toHaveLength(1)
  expect(store.getWorkspaceSession(HOST).lastVisitedAtByWorktreeId?.[SERVER_WORKTREE_ID]).toBe(1)
})
