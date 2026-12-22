import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_VIEW_CANCEL_CHANNEL,
  PLUGIN_VIEW_REROUTE_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import { setPluginFrameGuestLogSink } from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import {
  getPluginHostRendererActions,
  setPluginHostRendererRequest
} from './plugin-host-renderer-actions'
import { bindPluginDesktopViews } from './plugin-view-desktop-binding'
import type * as PluginViewRelay from './plugin-view-renderer-relay'

const mocks = vi.hoisted(() => ({
  requestPluginViewFromRenderer: vi.fn(),
  safelyRevealWindow: vi.fn(),
  ipcListeners: new Map<string, Set<(...args: unknown[]) => void>>()
}))

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  nativeImage: { createFromBitmap: vi.fn() },
  ipcMain: {
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      const set = mocks.ipcListeners.get(channel) ?? new Set()
      set.add(listener)
      mocks.ipcListeners.set(channel, set)
    },
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => {
      mocks.ipcListeners.get(channel)?.delete(listener)
    }
  }
}))
vi.mock('../../window/app-window-registry', () => ({
  appWindowByKey: (key: string) => ({
    trust: 'full',
    window: { key, webContents: { key } }
  }),
  isAppWindowRendererCrashed: () => false
}))
vi.mock('../../window/activation/focus-existing-window', () => ({
  safelyRevealWindow: mocks.safelyRevealWindow
}))
vi.mock('./plugin-view-renderer-relay', async (importOriginal) => {
  const actual = await importOriginal<typeof PluginViewRelay>()
  return {
    ...actual,
    requestPluginViewFromRenderer: (...args: unknown[]) =>
      mocks.requestPluginViewFromRenderer(...args)
  }
})

afterEach(() => {
  setPluginHostRendererRequest(null)
  setPluginViewForRpc(null)
  setPluginFrameGuestLogSink(null)
  mocks.requestPluginViewFromRenderer.mockReset()
  mocks.safelyRevealWindow.mockReset()
  mocks.ipcListeners.clear()
  vi.restoreAllMocks()
})

describe('plugin-view-desktop-binding window routing', () => {
  it('routes reveal-sidebar to the popped-out window owning workspaceId', async () => {
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    vi.spyOn(runtime.windowOwnership, 'hasNonMainOwners').mockReturnValue(true)
    vi.spyOn(runtime.windowOwnership, 'ownerOf').mockReturnValue('popout-1')
    mocks.requestPluginViewFromRenderer.mockResolvedValue({ requestId: 'r1', ok: true })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only ownership routing is exercised.
    bindPluginDesktopViews(false, {} as PluginService, () => null, runtime)

    await getPluginHostRendererActions()!.revealInSidebar('repo-1::/work/a')

    expect(mocks.requestPluginViewFromRenderer).toHaveBeenCalledWith(
      { key: 'popout-1' },
      { kind: 'reveal-sidebar', workspaceId: 'repo-1::/work/a' },
      10_000,
      undefined
    )
  })

  it('reroutes botId-only botItem.open once to the owning window and returns its real failure', async () => {
    const runtime = new OrcaRuntimeService(partialRuntimeStore())
    vi.spyOn(runtime.windowOwnership, 'hasNonMainOwners').mockReturnValue(true)
    vi.spyOn(runtime.windowOwnership, 'ownerOf').mockReturnValue('bot-win-1')
    mocks.requestPluginViewFromRenderer
      .mockResolvedValueOnce({
        requestId: 'r1',
        ok: false,
        code: PLUGIN_VIEW_REROUTE_WORKSPACE_CODE,
        message: 'owned by another window',
        reroute: { workspaceId: 'folder:bot-29', hostId: 'local' }
      } satisfies PluginViewReply)
      .mockResolvedValueOnce({
        requestId: 'r2',
        ok: false,
        code: 'item_not_found',
        message: 'Bot item #99 was not found.'
      } satisfies PluginViewReply)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only ownership routing is exercised.
    bindPluginDesktopViews(false, {} as PluginService, () => null, runtime)

    await expect(
      getPluginHostRendererActions()!.openBotItem({
        botId: 'bot-29',
        itemNumber: 99,
        revealInSidebar: true
      })
    ).rejects.toMatchObject({ code: 'action_failed', message: 'Bot item #99 was not found.' })

    expect(mocks.requestPluginViewFromRenderer).toHaveBeenCalledTimes(2)
    expect(mocks.requestPluginViewFromRenderer).toHaveBeenNthCalledWith(
      1,
      { key: 'main' },
      { kind: 'open-bot-item', botId: 'bot-29', itemNumber: 99, revealInSidebar: true },
      10_000,
      undefined
    )
    expect(mocks.requestPluginViewFromRenderer).toHaveBeenNthCalledWith(
      2,
      { key: 'bot-win-1' },
      {
        kind: 'open-bot-item',
        botId: 'bot-29',
        workspaceId: 'folder:bot-29',
        hostId: 'local',
        itemNumber: 99,
        revealInSidebar: true
      },
      10_000,
      undefined
    )
    expect(mocks.safelyRevealWindow).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'bot-win-1' })
    )
  })
})

describe('requestPluginViewFromRenderer cancellation', () => {
  it('sends PLUGIN_VIEW_CANCEL_CHANNEL and rejects with AbortError when signal aborts', async () => {
    const { requestPluginViewFromRenderer } = await vi.importActual<typeof PluginViewRelay>(
      './plugin-view-renderer-relay'
    )
    const sent: { channel: string; payload: unknown }[] = []
    const webContents = {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      },
      on: vi.fn(),
      removeListener: vi.fn()
    }
    const controller = new AbortController()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: relay uses only send/isDestroyed/on/removeListener.
    const pending = requestPluginViewFromRenderer(
      webContents as unknown as Electron.WebContents,
      { kind: 'open-bot-item', botId: 'bot-29', itemNumber: 29 } satisfies PluginViewRequestBody,
      10_000,
      controller.signal
    )
    const firstPayload = sent[0]?.payload
    expect(firstPayload).toMatchObject({ requestId: expect.any(String) })
    const requestId = (firstPayload as { requestId: string }).requestId
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(sent).toContainEqual({ channel: PLUGIN_VIEW_CANCEL_CHANNEL, payload: requestId })
  })
})
