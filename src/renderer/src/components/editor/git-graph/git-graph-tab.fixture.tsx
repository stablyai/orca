import type { Worktree } from '../../../../../shared/worktree/types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { FIXTURE_REPO, makeWorktree } from '../../sidebar/worktree-card-slot-fixture-seeds'
import { GitGraphTab } from './git-graph-tab'

const worktree: Worktree = {
  ...makeWorktree({ id: 'wt-graph', name: 'graph', agents: [] }, 0),
  hostId: 'local'
}
const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/2024_q3_exports'

// A history error that quotes a long path wraps inside a narrow split pane.
export const longPathError = defineFixture({
  width: 420,
  store: { repos: [FIXTURE_REPO], worktreesByRepo: { [FIXTURE_REPO.id]: [worktree] } },
  setup: () => {
    window.api.git.history = () =>
      Promise.reject(new Error(`fatal: not a git repository: '${LONG_PATH}/.git'`))
  },
  render: () => (
    <div className="h-[200px]">
      <GitGraphTab
        worktreeId={worktree.id}
        tabId="git-graph"
        fileId={`${worktree.id}::git-graph`}
        executionHostId="local"
      />
    </div>
  ),
  interact: () => new Promise((resolve) => setTimeout(resolve, 400))
})
