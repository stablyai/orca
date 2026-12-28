import { registerBoundPty, storeOf } from '../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID as WORKTREE_A
} from '../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
export const WORKTREE_B = 'repo-1::/workspace-b'
export const TAB_A = '11111111-1111-4111-8111-111111111111'
export const LEAF_A = '22222222-2222-4222-8222-222222222222'
export const TAB_B = '33333333-3333-4333-8333-333333333333'
export const LEAF_B = '44444444-4444-4444-8444-444444444444'

export function createRealRuntime() {
  const { runtime } = setupLayoutOwnerRuntime()
  registerBoundPty(runtime, 'pty-a', WORKTREE_A, null, { tabId: TAB_A, leafId: LEAF_A })
  registerBoundPty(runtime, 'pty-b', WORKTREE_B, null, { tabId: TAB_B, leafId: LEAF_B })
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession('local')
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...session,
      tabGroups: {
        ...session.tabGroups,
        [WORKTREE_A]: [
          { id: 'group-a1', worktreeId: WORKTREE_A, activeTabId: TAB_A, tabOrder: [TAB_A] }
        ],
        [WORKTREE_B]: [
          { id: 'group-b1', worktreeId: WORKTREE_B, activeTabId: TAB_B, tabOrder: [TAB_B] }
        ]
      }
    },
    'local'
  )
  return runtime
}
