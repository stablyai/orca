import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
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

  it('holds a navigation away from maximized Settings until its discard check approves', async () => {
    useAppStore.setState({ settingsWindowMaximized: true })
    settings = openSettingsWithUnsavedDraft()

    useAppStore.getState().setActiveView('tasks')
    expect(view()).toEqual({ open: true, activeView: 'settings' })
    await settings.answer(false)
    expect(view()).toEqual({ open: true, activeView: 'settings' })

    useAppStore.getState().setActiveView('tasks')
    await settings.answer(true)
    expect(view()).toEqual({ open: false, activeView: 'tasks' })
  })

  it('leaves the view behind floating Settings alone, then closes once approved', async () => {
    settings = openSettingsWithUnsavedDraft()

    useAppStore.getState().setActiveView('tasks')
    expect(view()).toEqual({ open: true, activeView: 'tasks' })
    await settings.answer(true)
    expect(view()).toEqual({ open: false, activeView: 'tasks' })
  })
})
