// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { ProjectSettingsSubpage } from '../repository/project/ProjectSettingsHub'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import type { SettingsProject } from '../navigation/settings-project-list'
import type { SettingsSearchResult } from '../navigation/settings-search-results'
import { useSettingsNavigationActions } from './settings-view-model'

afterEach(cleanup)

type NavigationModel = Parameters<typeof useSettingsNavigationActions>[0]
type NavigationInteractions = Parameters<typeof useSettingsNavigationActions>[1]

const REPO_SECTION_ID = 'repo-repo-local'

const localSetup: ProjectHostSetup = {
  id: 'setup-local',
  projectId: 'project-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  repoId: 'repo-local',
  path: '/work/local',
  displayName: 'local',
  setupState: 'ready',
  setupMethod: 'legacy-repo',
  createdAt: 0,
  updatedAt: 0
}
const sshSetup: ProjectHostSetup = {
  ...localSetup,
  id: 'setup-ssh',
  hostId: 'ssh:box',
  path: '/work/ssh'
}
const projectEntry: SettingsProject = {
  project: {
    id: 'project-1',
    displayName: 'Project',
    badgeColor: '#000000',
    sourceRepoIds: ['repo-local'],
    createdAt: 0,
    updatedAt: 0
  },
  setups: [localSetup, sshSetup],
  representativeRepoId: 'repo-local',
  selectionKey: 'project-1'
}

function createModel(overrides: Partial<NavigationModel> = {}): NavigationModel {
  const base: NavigationModel = {
    activeSectionId: REPO_SECTION_ID,
    setHighlightedSettingsTarget: vi.fn(),
    generalSubPage: null,
    setGeneralSubPage: vi.fn(),
    setMcpServerSubPage: vi.fn(),
    setProjectSubPage: vi.fn(),
    setActiveSectionId: vi.fn(),
    settingsProjectList: [projectEntry],
    settingsNavigationTarget: null,
    setSettingsProjectHostSelection: vi.fn(),
    setPendingNavRequestTick: vi.fn(),
    setSettingsSearchQuery: vi.fn(),
    settingsSearchQuery: '',
    releaseNativeAccounts: vi.fn(),
    projectSubPage: 'source-control',
    settingsProjectHostSelection: {},
    settingsProjectSetupSelection: {},
    settingsHostScope: LOCAL_SETTINGS_HOST_SCOPE,
    isWebClient: false,
    runtimeEnvironments: [],
    setSettingsHostChoice: vi.fn()
  }
  return { ...base, ...overrides }
}

function createInteractions(
  confirm: (signal?: AbortSignal) => Promise<boolean>
): NavigationInteractions {
  return {
    confirmDiscardSourceControlAiPromptChanges: confirm,
    contentScrollRef: { current: null },
    pendingNavSectionRef: { current: null },
    pendingScrollTargetRef: { current: null },
    pendingScrollTargetWatchRef: { current: null },
    pendingFocusTargetRef: { current: null },
    pendingFocusWatchRef: { current: null }
  }
}

function renderNavigation(
  model: NavigationModel,
  confirm: (signal?: AbortSignal) => Promise<boolean>
) {
  const interactions = createInteractions(confirm)
  return {
    model,
    ...renderHook(() => useSettingsNavigationActions(model, interactions))
  }
}

function searchResult(
  sectionId: string,
  projectSubPage?: ProjectSettingsSubpage
): SettingsSearchResult {
  return {
    key: `${sectionId}\u0000title`,
    section: {
      id: sectionId,
      title: 'Title',
      description: '',
      icon: () => null,
      searchEntries: [],
      group: 'projects'
    },
    entry: { title: 'Title', projectSubPage },
    isPane: false,
    targetId: 'target'
  }
}

it('asks before the project breadcrumb closes a dirty repository subpage', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.navigateToParent()
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(model.setProjectSubPage).not.toHaveBeenCalled()

  confirm.mockResolvedValueOnce(true)
  await act(async () => {
    await hook.result.current.navigateToParent()
  })
  expect(model.setProjectSubPage).toHaveBeenCalledWith(null)
})

it('keeps non-project breadcrumb parents on their existing local behavior', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel({ activeSectionId: 'mcp-servers', projectSubPage: null })
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.navigateToParent()
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(model.setMcpServerSubPage).toHaveBeenCalledWith(null)
})

it('asks before the header host picker switches checkout and host scope', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.selectProjectHeaderHost(sshSetup)
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(model.setSettingsProjectHostSelection).not.toHaveBeenCalled()
  expect(model.setSettingsHostChoice).not.toHaveBeenCalled()

  confirm.mockResolvedValueOnce(true)
  await act(async () => {
    await hook.result.current.selectProjectHeaderHost(sshSetup)
  })
  expect(model.setSettingsProjectHostSelection).toHaveBeenCalledWith(
    'project-1',
    'ssh:box',
    'setup-ssh'
  )
})

it('asks before the sidebar row closes a dirty repository subpage', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.scrollToSection(REPO_SECTION_ID)
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(model.setProjectSubPage).not.toHaveBeenCalled()
  expect(model.setActiveSectionId).not.toHaveBeenCalled()

  confirm.mockResolvedValueOnce(true)
  await act(async () => {
    await hook.result.current.scrollToSection(REPO_SECTION_ID)
  })
  expect(model.setProjectSubPage).toHaveBeenCalledWith(null)
  expect(model.setActiveSectionId).toHaveBeenCalledWith(REPO_SECTION_ID)
})

it('does not ask when the sidebar row is already on the repository hub', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel({ projectSubPage: null })
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.scrollToSection(REPO_SECTION_ID)
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(model.setActiveSectionId).toHaveBeenCalledWith(REPO_SECTION_ID)
})

it('asks before a same-section sidebar pick switches checkout', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.scrollToSection(REPO_SECTION_ID, {
      selectionKey: 'project-1',
      hostId: 'ssh:box',
      setupId: 'setup-ssh'
    })
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(model.setSettingsProjectHostSelection).not.toHaveBeenCalled()

  confirm.mockResolvedValueOnce(true)
  await act(async () => {
    await hook.result.current.scrollToSection(REPO_SECTION_ID, {
      selectionKey: 'project-1',
      hostId: 'ssh:box',
      setupId: 'setup-ssh'
    })
  })
  expect(model.setSettingsProjectHostSelection).toHaveBeenCalledWith(
    'project-1',
    'ssh:box',
    'setup-ssh'
  )
})

it('does not ask when the selected checkout is already active', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.scrollToSection(REPO_SECTION_ID, {
      selectionKey: 'project-1',
      hostId: LOCAL_EXECUTION_HOST_ID,
      setupId: 'setup-local'
    })
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(model.setSettingsProjectHostSelection).toHaveBeenCalledWith(
    'project-1',
    LOCAL_EXECUTION_HOST_ID,
    'setup-local'
  )
})

it('asks before a same-section search hit switches repository subpage', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.openSettingsSearchResult(searchResult(REPO_SECTION_ID, 'general'))
  })
  expect(confirm).toHaveBeenCalledTimes(1)
  expect(model.setProjectSubPage).not.toHaveBeenCalled()
  expect(model.setPendingNavRequestTick).not.toHaveBeenCalled()

  confirm.mockResolvedValueOnce(true)
  await act(async () => {
    await hook.result.current.openSettingsSearchResult(searchResult(REPO_SECTION_ID, 'general'))
  })
  expect(model.setProjectSubPage).toHaveBeenCalledWith('general')
  expect(model.setPendingNavRequestTick).toHaveBeenCalledTimes(1)
})

it('does not ask when a same-section search hit stays on the open subpage', async () => {
  const confirm = vi.fn(async () => false)
  const model = createModel()
  const hook = renderNavigation(model, confirm)

  await act(async () => {
    await hook.result.current.openSettingsSearchResult(
      searchResult(REPO_SECTION_ID, 'source-control')
    )
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(model.setProjectSubPage).toHaveBeenCalledWith('source-control')
})
