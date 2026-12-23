import { describe, expect, it } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { projectHostSetupProjectionFromRepos } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import { buildSettingsProjectList } from '../navigation/settings-project-list'
import { isHostsSubPageUnavailable } from './settings-project-subpage-availability'

const upstream = { owner: 'example', repo: 'app' }
const windowsCheckout: Repo = {
  id: 'app',
  path: 'C:\\src\\app',
  displayName: 'app',
  badgeColor: '',
  addedAt: 0,
  upstream
}
const sshCheckout: Repo = {
  ...windowsCheckout,
  id: 'app-ssh',
  path: '/home/dev/app',
  connectionId: 'devbox'
}
const repos = [windowsCheckout, sshCheckout]
const projection = projectHostSetupProjectionFromRepos(repos)
const [project] = buildSettingsProjectList(repos, {
  projects: projection.projects,
  projectHostSetups: projection.setups
})
const sectionId = `repo-${project.representativeRepoId}`

function checkoutOf(repo: Repo) {
  const setup = project.setups.find((entry) => entry.repoId === repo.id)
  if (!setup) {
    throw new Error(`missing checkout for ${repo.id}`)
  }
  return setup
}

function unavailable(overrides: Partial<Parameters<typeof isHostsSubPageUnavailable>[0]> = {}) {
  return isHostsSubPageUnavailable({
    projectSubPage: 'hosts',
    activeSectionId: sectionId,
    pendingSectionId: null,
    activeProject: project,
    activeCheckout: checkoutOf(sshCheckout),
    repos,
    ...overrides
  })
}

describe('isHostsSubPageUnavailable', () => {
  it('leaves Hosts & runtime when the project switches to a remote checkout', () => {
    expect(unavailable()).toBe(true)
    expect(unavailable({ activeCheckout: checkoutOf(windowsCheckout) })).toBe(false)
  })

  it('checks a search result for this project but not one that is still jumping to another', () => {
    expect(unavailable({ pendingSectionId: sectionId })).toBe(true)
    expect(unavailable({ pendingSectionId: 'repo-other' })).toBe(false)
  })

  it('ignores other subpages and sections without a project', () => {
    expect(unavailable({ projectSubPage: 'hooks' })).toBe(false)
    expect(unavailable({ projectSubPage: null })).toBe(false)
    expect(unavailable({ activeProject: undefined, activeCheckout: undefined })).toBe(false)
  })
})
