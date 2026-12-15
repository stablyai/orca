import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RepositoryLocationRow } from '../../settings/repository/RepositoryLocationRow'
import { SettingsGroup } from '../../settings/section-layout/SettingsGroup'
import RepoRelocationDialog from './RepoRelocationDialog'

const repo = {
  id: 'sample',
  displayName: 'sample-app',
  path: '/home/sample/Documents/projects/sample-app',
  badgeColor: '#6366f1',
  addedAt: 0
}
const path = '/home/sample/projects/sample-app'

export const settings = defineFixture({
  width: 560,
  render: () => (
    <div className="settings-view-shell p-4">
      <SettingsGroup title="Identity">
        <RepositoryLocationRow repo={repo} forceVisible />
      </SettingsGroup>
    </div>
  )
})

export const confirmation = defineFixture({
  width: 560,
  store: { repos: [repo] },
  render: () => <RepoRelocationDialog repo={repo} path={path} />
})

function relocationFailure(error: { code: string; message: string; data?: unknown }) {
  return defineFixture({
    width: 560,
    store: { repos: [repo] },
    setup() {
      const call = window.api.runtime.call
      window.api.runtime.call = async (request) =>
        request.method === 'repo.relocate'
          ? {
              id: 'sample',
              ok: false,
              error
            }
          : call(request)
    },
    render: () => <RepoRelocationDialog repo={repo} path="/home/sample/projects/other-app" />,
    interact: async () => {
      document
        .querySelector<HTMLButtonElement>('[data-slot="dialog-footer"] button:last-child')
        ?.click()
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
  })
}

export const mismatch = relocationFailure({
  code: 'repo_identity_mismatch',
  message: 'Different Git remote'
})

export const incomplete = relocationFailure({
  code: 'repo_relocation_incomplete',
  message: 'Migration incomplete',
  data: { repoId: repo.id, path, pending: ['chats'] }
})
