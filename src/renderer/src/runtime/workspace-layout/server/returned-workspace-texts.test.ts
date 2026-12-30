import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { showClosedUnsavedFilesToast } from '@/lib/editor/unsaved-files/closed-unsaved-files-toast'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import type { PureClientDesktopOverlayPatch } from '#shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import {
  setFrameDrawnServerWorkspaces,
  setPureClientPartitionFrozen
} from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { createPureClientDesktopOverlaySync } from './pure-client-desktop-overlay-sync'
import { createPureClientFreezeController } from './pure-client-freeze-controller'
import { installFrozenPureClientOverlayOwner } from './pure-client-overlay-flush'

const ENV = 'env-returned'
const WS = 'repo::/away'
const typed: PersistedOpenFile = {
  filePath: '/away/a.txt',
  relativePath: 'a.txt',
  worktreeId: WS,
  language: 'plaintext',
  runtimeEnvironmentId: ENV,
  dirtyDraftContent: 'typed'
}
const group = { id: 'group', worktreeId: WS, activeTabId: null, tabOrder: [] }
const closed = { fileId: 'a', filePath: typed.filePath, content: 'typed', draft: typed }

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const stop of cleanups.splice(0)) {
    stop()
  }
  setPureClientPartitionFrozen(ENV, false)
  useAppStore.setState(useAppStore.getInitialState(), true)
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  setFrameDrawnServerWorkspaces(ENV, new Set())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function openWindow(kept: PersistedOpenFile[]) {
  const patches: PureClientDesktopOverlayPatch[] = []
  const get = vi.fn(async () => ({
    ...getDefaultWorkspaceSession(),
    openFilesByWorktree: { [WS]: kept }
  }))
  const savePureClientDesktopOverlay = async (_env: string, patch: PureClientDesktopOverlayPatch) =>
    void patches.push(patch)
  vi.stubGlobal('window', {
    api: { session: { get, savePureClientDesktopOverlay } },
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  useAppStore.setState({ workspaceSessionReady: true, hydrationSucceeded: true })
  cleanups.push(installFrozenPureClientOverlayOwner(useAppStore))
  const controller = createPureClientFreezeController(ENV, useAppStore.getState)
  cleanups.push(() => controller.close(false))
  const draws = (groups: (typeof group)[] | undefined, hasFile: boolean): void => {
    setFrameDrawnServerWorkspaces(ENV, new Set(groups ? [WS] : []))
    useAppStore.setState({
      groupsByWorktree: groups ? { [WS]: groups } : {},
      openFiles: hasFile ? [{ ...typed, id: 'a', mode: 'edit', isDirty: true }] : [],
      editorDrafts: hasFile ? { a: 'typed' } : {}
    })
    controller.onFrameDrawn([WS])
  }
  draws([group], true)
  controller.settle(true, false)
  /** The worktree list, not a frame, takes the workspace; the window then waits before it reports. */
  const purges = (): void => {
    setFrameDrawnServerWorkspaces(ENV, new Set())
    useAppStore.setState({ groupsByWorktree: {}, openFiles: [], editorDrafts: {} })
    controller.onStoreChange(useAppStore.getState(), true)
  }
  return { draws, purges, get, lastPatch: () => patches.at(-1) }
}

it('offers a text again, once, when its workspace returns without the tab', async () => {
  vi.spyOn(toast, 'warning').mockReturnValue('notice')
  const dismiss = vi.spyOn(toast, 'dismiss').mockReturnValue('notice')
  const kept: PersistedOpenFile = { ...typed, fromProjectMove: true }
  const { draws, get, lastPatch } = openWindow([kept])

  draws(undefined, false)
  expect(lastPatch()).toMatchObject({ workspacesGone: [WS] })
  showClosedUnsavedFilesToast([closed], 'away', 0)

  draws([group], false)
  await vi.waitFor(() =>
    expect(useAppStore.getState().strandedEditorDrafts).toEqual({ [WS]: [kept] })
  )
  expect(dismiss).toHaveBeenCalledWith('notice')

  useAppStore.setState({ strandedEditorDrafts: {} })
  draws([group], false)
  await Promise.resolve()
  expect(get).toHaveBeenCalledOnce()
})

it('offers the text of a workspace that is back before the window reported it missing', async () => {
  const kept: PersistedOpenFile = { ...typed, fromProjectMove: true }
  const { draws, purges } = openWindow([kept])
  purges()
  draws([group], false)
  await vi.waitFor(() =>
    expect(useAppStore.getState().strandedEditorDrafts).toEqual({ [WS]: [kept] })
  )
})

it('still calls a workspace missing whose files close with a later change', () => {
  const patches: PureClientDesktopOverlayPatch[] = []
  const { sync } = createPureClientDesktopOverlaySync(ENV, {
    debounceMs: 0,
    sendPatch: (_env, patch) => patches.push(patch)
  })
  const shows = (state: Partial<AppState>): void => {
    useAppStore.setState(state)
    sync(useAppStore.getState())
  }
  setFrameDrawnServerWorkspaces(ENV, new Set([WS]))
  shows({
    groupsByWorktree: { [WS]: [group] },
    openFiles: [{ ...typed, id: 'a', mode: 'edit', isDirty: true }],
    editorDrafts: { a: 'typed' }
  })
  setFrameDrawnServerWorkspaces(ENV, new Set())
  shows({ groupsByWorktree: {} })
  shows({ openFiles: [], editorDrafts: {} })
  expect(patches.at(-1)).toMatchObject({ workspacesGone: [WS] })
})

it('does not call a workspace missing that another window took', () => {
  const { draws, lastPatch } = openWindow([])
  setWindowOwnershipSnapshot(
    {
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf('runtime:env-returned', WS)]: 'win-2' }
    },
    { hydrated: true }
  )
  draws(undefined, false)
  expect(lastPatch()?.draftsRemove).toHaveLength(1)
  expect(lastPatch()?.workspacesGone).toBeUndefined()
})

it('lets main forget the text of a tab closed in a workspace that stays', () => {
  const { draws, lastPatch } = openWindow([])
  draws([], false)
  expect(lastPatch()?.draftsRemove).toHaveLength(1)
  expect(lastPatch()?.workspacesGone).toBeUndefined()
})
