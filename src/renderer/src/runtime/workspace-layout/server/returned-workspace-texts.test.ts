import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { showClosedUnsavedFilesToast } from '@/components/editor/model-lifetime/retention/closed-unsaved-files-toast'
import { useAppStore } from '@/store/index'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type { PureClientDesktopOverlayPatch } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { createPureClientFreezeController } from './pure-client-freeze-controller'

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

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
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
  const controller = createPureClientFreezeController(ENV, useAppStore.getState)
  const draws = (groups: (typeof group)[] | undefined, hasFile: boolean): void => {
    useAppStore.setState({
      groupsByWorktree: groups ? { [WS]: groups } : {},
      openFiles: hasFile ? [{ ...typed, id: 'a', mode: 'edit', isDirty: true }] : [],
      editorDrafts: hasFile ? { a: 'typed' } : {}
    })
    controller.onFrameDrawn([WS])
  }
  draws([group], true)
  controller.settle(true, false)
  return { draws, get, lastPatch: () => patches.at(-1) }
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

it('lets main forget the text of a tab closed in a workspace that stays', () => {
  const { draws, lastPatch } = openWindow([])
  draws([], false)
  expect(lastPatch()?.draftsRemove).toHaveLength(1)
  expect(lastPatch()?.workspacesGone).toBeUndefined()
})
