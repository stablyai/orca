// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { getRepositoryPaneSearchMetadata } from './repository-search'
import { showsProjectRuntimeSetting } from './runtime/project-runtime-setting-visibility'
import { RepositoryIdentitySearchRows } from './RepositoryIdentitySearchRows'

const searchState = { settingsSearchQuery: 'project runtime' }
vi.mock('@/store/retained-views/app-state-view', () => ({
  useAppStateValue: (selector: (state: typeof searchState) => unknown) => selector(searchState)
}))
vi.mock('../../wsl-move/wsl-move-entry', () => ({ useWslMoveTargetForRepo: () => null }))
vi.mock('../../../runtime/hosts/wsl/use-wsl-hosts-enabled', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWslHostsAcceptNewWork: () => false
}))
vi.mock('./RepositoryJiraProjectSection', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RepositoryJiraProjectSection: () => null
}))
vi.mock('./RepositoryAgentTrustSection', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RepositoryAgentTrustSection: () => null
}))
vi.mock('./RepositoryBrowserProfileSection', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RepositoryBrowserProfileSection: () => null
}))
vi.mock('./claude-account/RepositoryClaudeAccountSection', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  RepositoryClaudeAccountSection: () => null
}))
vi.mock('./identity/RepositoryIconPicker', () => ({ RepositoryIconPicker: () => null }))
vi.mock('./RepositorySettingsDraftInput', () => ({ RepoSettingsDraftInput: () => null }))

afterEach(cleanup)

const folderRepo: Repo = {
  id: 'repo-downloads',
  path: 'C:\\Users\\me\\Downloads',
  displayName: 'Downloads',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'folder'
}

it('indexes and renders a C:\\ folder project runtime setting in settings search', () => {
  const { projectRuntime } = getRepositoryPaneSearchMetadata(folderRepo, {
    windowsRuntimeSupported: true
  })
  expect(projectRuntime.map((entry) => entry.title)).toEqual(['Project runtime'])

  const settings = {
    ...getDefaultSettings('/tmp/fixture-home'),
    localWindowsRuntimeDefault: { kind: 'wsl' as const, distro: 'Ubuntu' }
  }
  render(
    <RepositoryIdentitySearchRows
      repo={folderRepo}
      project={{
        id: 'project-downloads',
        displayName: 'Downloads',
        badgeColor: '#000',
        kind: 'folder',
        sourceRepoIds: [folderRepo.id],
        createdAt: 0,
        updatedAt: 0
      }}
      selectedHostId="local"
      searchQuery={searchState.settingsSearchQuery}
      forceVisible={false}
      settings={settings}
      repoOwnerSettings={settings}
      isLocalWindowsProject={showsProjectRuntimeSetting(folderRepo, true)}
      wslAvailable
      wslDistros={['Ubuntu']}
      wslCapabilitiesLoading={false}
      runtimeSessionSummary={{ liveTerminalCount: 0, activeTaskCount: 0 }}
      projectRuntimeEntries={projectRuntime}
      updateSelectedRepo={() => {}}
      updateProject={() => {}}
      refreshRepoWorktrees={() => {}}
    />
  )
  expect(screen.getByRole('radio', { name: 'Windows' })).toBeTruthy()
})
