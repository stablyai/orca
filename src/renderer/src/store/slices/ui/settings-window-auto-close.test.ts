import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { captureSettingsLeaveForWorkspaceTab } from '@/lib/settings-leave-for-workspace-tab'
import {
  openSettingsWithUnsavedDraft,
  type UnsavedSettings
} from '../../../components/settings/page/settings-unsaved-draft.test-fixture'

let settings: UnsavedSettings | null = null

function view(): { open: boolean; activeView: string } {
  const state = useAppStore.getState()
  return { open: state.settingsWindowOpen, activeView: state.activeView }
}

beforeEach(() => {
  useAppStore.setState({ activeView: 'terminal', settingsWindowMaximized: false })
})

afterEach(() => {
  settings?.close()
  settings = null
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('Settings window', () => {
  it('is the settings view exactly while it is open and maximized', () => {
    settings = openSettingsWithUnsavedDraft()
    const { setSettingsWindowMaximized } = useAppStore.getState()
    expect(view()).toEqual({ open: true, activeView: 'terminal' })

    setSettingsWindowMaximized(true)
    expect(view()).toEqual({ open: true, activeView: 'settings' })
    setSettingsWindowMaximized(false)
    expect(view()).toEqual({ open: true, activeView: 'terminal' })
    setSettingsWindowMaximized(true)

    useAppStore.getState().closeSettingsPage()
    expect(view()).toEqual({ open: false, activeView: 'terminal' })
    useAppStore.getState().openSettingsPage()
    expect(view()).toEqual({ open: true, activeView: 'settings' })
  })

  it('leaves maximized Settings with the view, and a page closing back to it reopens it', () => {
    useAppStore.setState({ settingsWindowMaximized: true })
    settings = openSettingsWithUnsavedDraft()

    useAppStore.getState().openActivityPage()
    expect(view()).toEqual({ open: false, activeView: 'activity' })
    useAppStore.getState().closeActivityPage()
    expect(view()).toEqual({ open: true, activeView: 'settings' })
    useAppStore.getState().closeSettingsPage()
    expect(view()).toEqual({ open: false, activeView: 'terminal' })
  })

  it('keeps floating Settings when its discard check is cancelled, and restores to the view behind it', async () => {
    settings = openSettingsWithUnsavedDraft()

    useAppStore.getState().setActiveView('tasks')
    await settings.answer(false)
    expect(view()).toEqual({ open: true, activeView: 'tasks' })

    useAppStore.getState().setSettingsWindowMaximized(true)
    useAppStore.getState().setSettingsWindowMaximized(false)
    expect(view()).toEqual({ open: true, activeView: 'tasks' })

    useAppStore.getState().setActiveView('terminal')
    await settings.answer(true)
    expect(view()).toEqual({ open: false, activeView: 'terminal' })
  })

  it('makes Settings reopened while maximized the settings view', () => {
    useAppStore.setState({ settingsWindowMaximized: true })
    settings = openSettingsWithUnsavedDraft()

    useAppStore.getState().closeSettingsPage()
    useAppStore.setState({ settingsWindowOpen: true })
    expect(view()).toEqual({ open: true, activeView: 'settings' })
    useAppStore.getState().closeSettingsPage()
    expect(view()).toEqual({ open: false, activeView: 'terminal' })
  })

  it('does not close Settings maximized right after a navigation behind it', async () => {
    settings = openSettingsWithUnsavedDraft()

    useAppStore.getState().setActiveView('tasks')
    useAppStore.getState().setSettingsWindowMaximized(true)
    await settings.answer(true)
    expect(view()).toEqual({ open: true, activeView: 'settings' })
  })

  it('lets a workspace tab close only the Settings visit it was opened from', async () => {
    const leaveBefore = captureSettingsLeaveForWorkspaceTab()
    settings = openSettingsWithUnsavedDraft()
    leaveBefore()
    await settings.answer(true)
    expect(view()).toEqual({ open: true, activeView: 'terminal' })

    captureSettingsLeaveForWorkspaceTab()()
    await settings.answer(true)
    expect(view()).toEqual({ open: false, activeView: 'terminal' })
  })
})
