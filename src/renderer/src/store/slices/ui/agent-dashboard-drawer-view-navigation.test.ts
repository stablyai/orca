// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { showWorkspaceListThen } from '@/components/app-rail/app-rail-navigation'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

const initial = useAppStore.getState()

function settingsWith(patch: Partial<GlobalSettings>): GlobalSettings {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only read the patched settings flags when initial.settings is unset.
  return { ...initial.settings, ...patch } as GlobalSettings
}

beforeEach(() => {
  useAppStore.setState({
    activeView: 'terminal',
    agentDashboardDrawerOpen: true,
    sidebarOpen: true,
    settings: settingsWith({ skillsPageAvailable: true, experimentalAppRail: false })
  })
})

afterEach(() => {
  useAppStore.setState(initial, true)
})

it('closes the agent dashboard drawer on page navigation actions including same-view re-clicks', () => {
  const actions: [string, () => void, string][] = [
    ['openAutomationsPage', () => useAppStore.getState().openAutomationsPage(), 'automations'],
    [
      'openAutomationsPage (already active)',
      () => useAppStore.getState().openAutomationsPage(),
      'automations'
    ],
    ['openTaskPage', () => useAppStore.getState().openTaskPage(), 'tasks'],
    ['openSkillsPage', () => useAppStore.getState().openSkillsPage(), 'skills'],
    ['openArtifactsPage', () => useAppStore.getState().openArtifactsPage(), 'artifacts'],
    ['openMobilePage', () => useAppStore.getState().openMobilePage(), 'mobile'],
    ['openPluginsPage', () => useAppStore.getState().openPluginsPage(), 'plugins'],
    ['openActivityPage', () => useAppStore.getState().openActivityPage(), 'activity'],
    ['openSettingsPage', () => useAppStore.getState().openSettingsPage(), 'settings'],
    ['setActiveView', () => useAppStore.getState().setActiveView('automations'), 'automations']
  ]

  for (const [label, navigate, expectedView] of actions) {
    useAppStore.getState().setAgentDashboardDrawerOpen(true)
    navigate()
    const state = useAppStore.getState()
    expect(state.activeView, label).toBe(expectedView)
    expect(state.agentDashboardDrawerOpen, label).toBe(false)
  }

  // Selecting a terminal workspace calls setActiveView('terminal') without leaving the workspace view.
  useAppStore.setState({ activeView: 'terminal', agentDashboardDrawerOpen: true })
  useAppStore.getState().setActiveView('terminal')
  expect(useAppStore.getState().activeView).toBe('terminal')
  expect(useAppStore.getState().agentDashboardDrawerOpen).toBe(true)
})

it('keeps the drawer open when showWorkspaceListThen returns from a rail page to Workspaces', () => {
  useAppStore.setState({
    activeView: 'automations',
    agentDashboardDrawerOpen: false,
    settings: settingsWith({ experimentalAppRail: true })
  })

  const redirected = showWorkspaceListThen(useAppStore, () =>
    useAppStore.getState().setAgentDashboardDrawerOpen(true)
  )
  expect(redirected).toBe(true)
  expect(useAppStore.getState().activeView).toBe('terminal')
  expect(useAppStore.getState().agentDashboardDrawerOpen).toBe(true)
})
