import { expect, it } from 'vitest'
import { buildUiUnloadPatch } from '@/app-shell/shutdown/shutdown-ui-patch'
import { selectAppRailAutoHide } from '@/components/app-rail/app-rail-layout'
import { capturePersistedUIWriteBaseline } from './persisted-ui-write-baseline'
import { buildActivationStateTransition } from '@/lib/workspace/activation/worktree-activation-visit'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'
import { trackAppRailSettingsWrite } from './app-rail-preview-preferences'

it('preserves a newer off/on edit while reconciling untouched preview choices', async () => {
  const store = createUIStore()
  const state = store.getState()
  state.setAppRailIntroStage('preview')
  state.updateAppRailPreferences({ showMobileButton: true, showTasksButton: true })
  const preview = store.getState().appRailPreview
  if (!preview) {
    throw new Error('Expected an active preview')
  }
  const pending = trackAppRailSettingsWrite(
    store.setState,
    preview,
    { showMobileButton: false, showTasksButton: false },
    Promise.resolve()
  )
  state.updateAppRailPreferences({ showMobileButton: false })
  state.updateAppRailPreferences({ showMobileButton: true })
  await pending
  expect(store.getState().appRailPreview?.preferences).toEqual({ showMobileButton: true })
})

it('docks the preview without overwriting saved auto-hide unless the user changes it', () => {
  const store = createUIStore()
  const settings = { experimentalAppRail: false, appRailAutoHide: true }
  const autoHide = () => selectAppRailAutoHide({ ...store.getState(), settings })
  store.getState().setAppRailIntroStage('preview')
  expect(autoHide()).toBe(false)
  expect(store.getState().appRailPreview?.preferences).not.toHaveProperty('appRailAutoHide')

  store.getState().updateAppRailPreferences({ appRailAutoHide: true })
  expect(autoHide()).toBe(true)
  store.getState().updateAppRailPreferences({ appRailAutoHide: false })
  expect(store.getState().appRailPreview?.preferences.appRailAutoHide).toBe(false)
})

it('keeps preview navigation out of both the debounced sidebar write and the quit patch', () => {
  const store = createUIStore()
  const saved = makePersistedUI({ sidebarOpen: false })
  store.getState().hydratePersistedUI(saved)
  store.setState({ activeView: 'tasks', persistedUIReady: true })
  store.getState().setAppRailIntroStage('preview')
  store.setState({ activeView: 'terminal', sidebarOpen: true })
  store.getState().hydratePersistedUI(saved)
  expect(store.getState().sidebarOpen).toBe(true)
  expect(capturePersistedUIWriteBaseline(store.getState()).sidebarOpen).toBe(false)
  store.getState().setGroupProjectsByHost(true)
  expect(buildUiUnloadPatch(store.getState())).toEqual({
    activeView: 'tasks',
    groupProjectsByHost: true
  })
  store.getState().setAppRailIntroStage(null)
  store.getState().setGroupProjectsByHost(false)
  expect(capturePersistedUIWriteBaseline(store.getState()).sidebarOpen).toBe(true)
  expect(buildUiUnloadPatch(store.getState())).toEqual({
    activeView: 'terminal',
    groupProjectsByHost: false
  })
})

it('retains sidebar workspace visits independently of pages opened during preview', () => {
  const store = createUIStore()
  const a = makeWorktree({ id: 'repo::/a', repoId: 'repo' })
  const b = makeWorktree({ id: 'repo::/b', repoId: 'repo' })
  store.setState({
    activeWorktreeId: a.id,
    activeWorkspaceExecutionHostId: null,
    worktreesByRepo: { repo: [a, b] },
    getKnownWorktreeById: (id) => [a, b].find((worktree) => worktree.id === id),
    lastVisitedAtByWorktreeId: {}
  })
  const state = store.getState()
  state.recordWorktreeVisit(a.id)
  state.setAppRailIntroStage('preview')
  state.recordViewVisit('skills')
  const visit = buildActivationStateTransition(store.getState(), b.id, {
    repoId: b.repoId,
    stampsVisit: true,
    nextHostId: null
  })
  store.setState(visit!.stateTransition(store.getState()).patch)
  state.recordViewVisit('tasks')
  expect(store.getState().appRailPreview?.workspaceHistory).toEqual({
    worktreeNavHistory: [a.id, b.id],
    worktreeNavHistoryIndex: 1
  })
})
