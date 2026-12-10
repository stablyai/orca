import { afterEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { openSettingsWithUnsavedDraft } from '@/components/settings/page/settings-unsaved-draft.test-fixture'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { showWorkspaceTabs } from './http-link-browser-placement'

const cleanups: (() => void)[] = []

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('showWorkspaceTabs', () => {
  it('moves Settings out of the way of a workspace that is already behind it', () => {
    useAppStore.setState({ activeView: 'terminal', settingsWindowOpen: true })

    showWorkspaceTabs(useAppStore.getState(), 'wt-1')

    expect(useAppStore.getState()).toMatchObject({
      activeView: 'terminal',
      settingsWindowOpen: false
    })
  })

  it('asks before leaving unsaved Settings: Cancel keeps it, Discard closes it', async () => {
    const settings = openSettingsWithUnsavedDraft()
    cleanups.push(settings.close)

    showWorkspaceTabs(useAppStore.getState(), 'wt-1')
    expect(useAppStore.getState().settingsWindowOpen).toBe(true)
    await settings.answer(false)
    expect(useAppStore.getState().settingsWindowOpen).toBe(true)

    showWorkspaceTabs(useAppStore.getState(), 'wt-1')
    await settings.answer(true)
    expect(useAppStore.getState().settingsWindowOpen).toBe(false)
  })

  it('leaves Settings alone for the floating workspace, which shows above it', () => {
    useAppStore.setState({ activeView: 'terminal', settingsWindowOpen: true })

    showWorkspaceTabs(useAppStore.getState(), FLOATING_TERMINAL_WORKTREE_ID)

    expect(useAppStore.getState().settingsWindowOpen).toBe(true)
  })
})
