import { afterEach, describe, expect, it } from 'vitest'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { pruneWorktreeStateForRepo } from './repo-worktree-pruning'

let cleanup = (): void => {}
afterEach(() => {
  cleanup()
  cleanup = () => {}
})

function sessionWithChat(): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    unifiedTabs: {
      [MOVED_REPO_WORKTREE_ID]: [
        {
          id: 'chat-1',
          entityId: 'session-1',
          groupId: 'group-1',
          worktreeId: MOVED_REPO_WORKTREE_ID,
          contentType: 'agent-session',
          label: 'Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  }
}

describe('pruneWorktreeStateForRepo', () => {
  it("keeps a moved project's chats in this computer's partition when its local row goes", async () => {
    cleanup = (await seedRecordedWslMove()).cleanup
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prune reads only these fields and treats the rest as absent.
    const state = {
      worktreeMeta: { [MOVED_REPO_WORKTREE_ID]: { hostId: 'local' } },
      workspaceSession: sessionWithChat(),
      workspaceSessionsByHostId: { local: sessionWithChat() },
      worktreeLineageById: {},
      workspaceLineageByChildKey: {}
    } as unknown as PersistedState

    pruneWorktreeStateForRepo(state, 'repo-1', 'local', () => {})

    expect(state.workspaceSession.unifiedTabs?.[MOVED_REPO_WORKTREE_ID]).toHaveLength(1)
    expect(
      state.workspaceSessionsByHostId?.local?.unifiedTabs?.[MOVED_REPO_WORKTREE_ID]
    ).toHaveLength(1)
  })
})
