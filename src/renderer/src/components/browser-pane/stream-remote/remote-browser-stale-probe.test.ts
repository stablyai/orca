// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useRemoteBrowserPageContextMenu } from './remote-browser-page-context-menu'
import { useRemoteBrowserSelectPopup } from './remote-browser-select-popup'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

afterEach(() => {
  cleanup()
  rpc.mockReset()
})

const evalReply = (value: object) => ({ result: JSON.stringify(value) })

it('keeps a slow right-click probe off the menu opened after it', async () => {
  const probe = Promise.withResolvers<unknown>()
  rpc.mockReturnValue(probe.promise)
  const queued: Promise<void>[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening a probed menu reads only these
  const params = {
    hostContextMenus: { supported: false, setListener: () => {} },
    browserTabUrl: 'https://example.test/',
    imageRef: { current: null },
    runtimeTarget: () => ({ kind: 'environment', environmentId: 'env' }),
    lifecycle: { tokens: { remotePage: 'page' } },
    getRemoteImagePoint: () => ({ x: 1, y: 1 }),
    enqueueRemoteInput: async (run: () => Promise<void>) => void queued.push(run()),
    createRemoteOperationToken: () => ({}),
    isCurrentRemoteOperationToken: () => true,
    mountedRef: { current: true },
    setPaneNotice: () => {}
  } as unknown as Parameters<typeof useRemoteBrowserPageContextMenu>[0]
  const { result } = renderHook(() => useRemoteBrowserPageContextMenu(params))
  const rightClick = (): void =>
    act(() =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads position and preventDefault
      result.current.handleRemoteContextMenu({
        clientX: 1,
        clientY: 1,
        preventDefault: () => {}
      } as unknown as React.MouseEvent<HTMLImageElement>)
    )

  rightClick()
  act(() => result.current.setContextMenu(null))
  rpc.mockReturnValue(new Promise(() => {}))
  rightClick()
  await act(async () => {
    probe.resolve(evalReply({ linkUrl: 'https://old.test/', pageUrl: '', selectionText: '' }))
    await queued[0]
  })

  expect(result.current.contextMenu?.linkUrl).toBeNull()
})

it("does not file one page's select focus under the URL navigated to meanwhile", async () => {
  const read = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(read.promise).mockResolvedValue(evalReply({ selectFocused: false }))
  let url = 'https://example.test/one'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a key read that finds no list reads only these
  const params = {
    isActive: true,
    busy: false,
    imageRef: { current: null },
    isCurrentRemoteOperationToken: () => true,
    getPageUrl: () => url
  } as unknown as Parameters<typeof useRemoteBrowserSelectPopup>[0]
  const { result } = renderHook(() => useRemoteBrowserSelectPopup(params))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked RPC ignores the target and token
  const press = { pageId: 'page', key: 'Enter' } as unknown as Parameters<
    typeof result.current.readSelectPopupAfterKey
  >[0]

  const first = result.current.readSelectPopupAfterKey(press)
  url = 'https://example.test/two'
  read.resolve(evalReply({ selectFocused: false, popup: null }))
  await first
  await result.current.readSelectPopupAfterKey(press)

  expect(rpc).toHaveBeenCalledTimes(2)
})
