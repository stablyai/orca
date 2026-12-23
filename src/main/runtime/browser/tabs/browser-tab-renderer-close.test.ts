import { afterEach, expect, it, vi } from 'vitest'
import { setRuntimeDesktopSurface } from '../../construction/runtime-desktop-surface'
import { closeBrowserTabInRenderer } from './browser-tab-renderer-close'

afterEach(() => {
  setRuntimeDesktopSurface(null)
})

function installSurface(ready: boolean) {
  const whenBrowserTabsReady = vi.fn(async () => ready)
  const requests: [number, string][] = []
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: () => true,
    hasLiveRenderer: () => true,
    sendToWindow: () => true,
    whenBrowserTabsReady,
    requestRenderer: <T>(id: number, request: { channel: string }) => (
      requests.push([id, request.channel]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no caller here reads past the request id.
      Promise.resolve({ requestId: 'r1' } as T)
    )
  })
  return { whenBrowserTabsReady, requests }
}

it('does not dispatch the close when the renderer never becomes ready', async () => {
  const { whenBrowserTabsReady, requests } = installSurface(false)
  await expect(closeBrowserTabInRenderer(42, 'page-1', undefined)).rejects.toThrow(
    'No renderer window became ready in time'
  )
  expect(whenBrowserTabsReady).toHaveBeenCalledWith(42, 10_000)
  expect(requests).toEqual([])
})

it('dispatches the close once the renderer is ready', async () => {
  const { requests } = installSurface(true)
  await expect(closeBrowserTabInRenderer(42, 'page-1', undefined)).resolves.toBeUndefined()
  expect(requests).toEqual([[42, 'browser:requestTabClose']])
})

it('keeps the runtime close skipReadinessWait path unchanged', async () => {
  const { whenBrowserTabsReady, requests } = installSurface(false)
  await expect(
    closeBrowserTabInRenderer(42, 'page-1', 'ws-1', { skipReadinessWait: true })
  ).resolves.toBeUndefined()
  expect(whenBrowserTabsReady).not.toHaveBeenCalled()
  expect(requests).toEqual([[42, 'browser:requestTabClose']])
})
