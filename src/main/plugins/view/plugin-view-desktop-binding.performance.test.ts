import { afterEach, expect, it, vi } from 'vitest'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  resolvePluginViewForRpc,
  setPluginViewForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import { setPluginFrameGuestLogSink } from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from './plugin-host-renderer-actions'
import type { PluginViewDesktopDeps } from './plugin-view-desktop'
import { bindPluginDesktopViews } from './plugin-view-desktop-binding'

vi.mock('../../window/app-window-registry', () => ({
  appWindowByKey: (key: string) => ({ trust: 'full', window: { webContents: { key } } }),
  isAppWindowRendererCrashed: () => false
}))
vi.mock('./plugin-view-desktop', () => ({
  createPluginViewDesktop: ({ editorContents }: PluginViewDesktopDeps) => ({
    open: ({ filePath }: { filePath: string }) => editorContents(filePath)
  })
}))

afterEach(() => {
  setPluginHostRendererRequest(null)
  setPluginViewForRpc(null)
  setPluginFrameGuestLogSink(null)
  vi.restoreAllMocks()
})

it('routes outside files to main only after publication and never starts workspace discovery', async () => {
  class Runtime extends OrcaRuntimeService {
    scans = 0
    protected override async computeResolvedWorktrees() {
      this.scans++
      return super.computeResolvedWorktrees()
    }
    publishEmptyList() {
      return this.resolvedWorktrees.getSnapshot(
        async () => ({ worktrees: [], platformByRepoId: new Map() }),
        0,
        0
      )
    }
  }
  const runtime = new Runtime(partialRuntimeStore())
  vi.spyOn(runtime.windowOwnership, 'hasNonMainOwners').mockReturnValue(true)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both routes resolve the window without calling any plugin service methods.
  bindPluginDesktopViews(false, {} as PluginService, () => null, runtime)
  const view = await resolvePluginViewForRpc()
  const open = () => view!.open({ pluginKey: 'editor', filePath: '/outside/file.txt' })
  await expect(open()).rejects.toThrow('cannot resolve the workspace')
  await expect(
    getPluginHostRendererActions()!.openFile('identity:wt2:local:uuid-1', 'file')
  ).rejects.toThrow('cannot resolve the workspace')
  await runtime.publishEmptyList()
  await expect(open()).resolves.toEqual({ key: 'main' })
  expect(runtime.scans).toBe(0)
})
