import { useAppStoreKey } from '@/store/use-app-store-keys'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { makeRepo, makeWorktree } from '../../../worktree-jump/worktree-jump-palette-test-fixtures'
import WorktreeMetaDialog from '../../../sidebar/workspace-card/metadata/WorktreeMetaDialog'
import { RepositoryIconPicker } from './RepositoryIconPicker'
import type { AppState } from '@/store/types'

const repo = { ...makeRepo(), displayName: 'Field Notes' }
const worktree = makeWorktree('field-notes', 'Field Notes main', { repoId: repo.id })
const updateRepo: AppState['updateRepo'] = async (id, updates) => {
  useAppStore.setState((state) => ({
    repos: state.repos.map((project) =>
      project.id === id ? Object.assign({}, project, updates) : project
    )
  }))
  return true
}

function ProjectIconSettings(): React.JSX.Element {
  const project = useAppStoreKey('repos', (repos) => repos[0]!)
  return (
    <div className="settings-view-shell bg-background p-5 text-foreground">
      <RepositoryIconPicker repo={project} updateRepo={updateRepo} />
    </div>
  )
}

export const settings = defineFixture({
  width: 560,
  store: { repos: [repo] },
  render: () => <ProjectIconSettings />
})

export const workspaceDetails = defineFixture({
  width: 700,
  store: {
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    activeModal: 'edit-meta',
    modalData: { worktreeId: worktree.id, repoId: repo.id, focus: 'displayName' },
    updateRepo
  },
  render: () => <WorktreeMetaDialog />
})
