import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { MultiRepoRepositoryStatus } from '../../../../../../shared/project/source-control/multi-repo-source-control-types'
import type { TaskFolderSourceControlRoute } from '@/runtime/source-control/git/runtime-task-folder-client'
import { TaskFolderRepoCard } from './TaskFolderRepoCard'

const LONG_GIT_ERROR =
  "fatal: detected dubious ownership in repository at '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker_repository'"

const repo: MultiRepoRepositoryStatus = {
  rootPath: '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker',
  relativePath: 'services/billing_reconciliation_worker',
  displayName: 'billing_reconciliation_worker',
  branch: null,
  upstream: null,
  ahead: 0,
  behind: 0,
  changes: [],
  error: LONG_GIT_ERROR
}

const route: TaskFolderSourceControlRoute = {
  target: { kind: 'local' },
  worktreeId: 'task-folder-1',
  hostId: null
}

// A failed multi-repo git status quotes an absolute repository path; it must wrap in the narrow card.
export const longGitErrorScenario = defineFixture({
  width: 320,
  render: () => (
    <TaskFolderRepoCard
      route={route}
      repo={repo}
      showIncludeToggle={false}
      included
      onToggleInclude={() => {}}
      defaultExpanded
      pushDisabled
      onPushAndPr={() => {}}
    />
  )
})
