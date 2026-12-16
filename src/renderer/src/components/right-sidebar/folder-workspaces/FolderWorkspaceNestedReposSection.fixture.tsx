import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { MultiRepoWorkspaceStatusSnapshot } from '../../../../../shared/project/source-control/multi-repo-source-control-types'
import { FolderWorkspaceNestedReposSection } from './FolderWorkspaceNestedReposSection'

const WORKSPACE_ROOT = '/home/dev/workspaces/acme_platform'
const REPO_NAME = 'billing_reconciliation_worker'
const REPO_RELATIVE_PATH = `services/${REPO_NAME}`
const REPO_ROOT = `${WORKSPACE_ROOT}/${REPO_RELATIVE_PATH}`
const LONG_GIT_ERROR = `fatal: detected dubious ownership in repository at '${REPO_ROOT}'`

const folderWorkspace = {
  id: 'folder-1',
  projectGroupId: 'group-1',
  name: 'acme_platform',
  folderPath: WORKSPACE_ROOT,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0
} satisfies FolderWorkspace

// Mirrors the aggregator's failed-status shape: no branch, no changes, only the error.
const snapshot = {
  workspaceRoot: WORKSPACE_ROOT,
  totalChangedFiles: 0,
  scannedAt: 0,
  repositories: [
    {
      rootPath: REPO_ROOT,
      relativePath: REPO_RELATIVE_PATH,
      displayName: REPO_NAME,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      changes: [],
      error: LONG_GIT_ERROR
    }
  ]
} satisfies MultiRepoWorkspaceStatusSnapshot

async function waitForElement<T extends Element>(find: () => T | null | undefined): Promise<T> {
  for (let frameCount = 0; frameCount < 20; frameCount += 1) {
    const element = find()
    if (element) {
      return element
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error('Fixture element did not render')
}

export const longGitError = defineFixture({
  width: 320,
  setup: () => {
    // Why whole namespace: the web bridge has no `projects` API, so assigning one method does not stick.
    Object.assign(window.api, { projects: { getMultiRepoStatus: async () => snapshot } })
  },
  render: () => (
    <FolderWorkspaceNestedReposSection folderWorkspace={folderWorkspace} refreshTick={0} />
  ),
  interact: async (frame) => {
    const header = await waitForElement(() =>
      Array.from(frame.querySelectorAll('button')).find((button) =>
        button.textContent?.includes(REPO_NAME)
      )
    )
    header.click()
    await waitForElement(() =>
      Array.from(frame.querySelectorAll('p')).find((paragraph) =>
        paragraph.textContent?.includes('dubious ownership')
      )
    )
  }
})
