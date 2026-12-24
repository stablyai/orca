import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type {
  MediaPicker,
  PickedMobileFile,
  PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { useMobileImageAttachment } from './use-mobile-image-attachment'

const pickImages = vi.hoisted(() => vi.fn<MediaPicker['pickImages']>())
const pickFiles = vi.hoisted(() => vi.fn<MediaPicker['pickFiles']>())
vi.mock('../../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages, pickFiles })
}))

const pickedFile: PickedMobileFile = {
  name: 'fixture.txt',
  mime: 'text/plain',
  byteLength: 4,
  chunks: async function* () {
    yield 'ZmlsZQ=='
  }
}
const ok = (result: unknown): RpcResponse => ({ id: 'reply', ok: true, result })

async function* yieldFrom<T>(promise: Promise<readonly T[]>): AsyncGenerator<T> {
  for (const item of await promise) {
    yield item
  }
}

function recordingClient(commit: () => Promise<RpcResponse> = async () => ok('/tmp/fixture.txt')) {
  const requests: string[] = []
  const client: RpcClient = {
    async sendRequest(method) {
      requests.push(method)
      switch (method) {
        case 'clipboard.startImageUpload':
          return ok({ uploadId: 'upload' })
        case 'clipboard.appendImageUploadChunk':
          return ok({})
        case 'clipboard.commitImageUpload':
          return commit()
        case 'terminal.send':
          return ok({ send: { accepted: true } })
        default:
          throw new Error(`unexpected request: ${method}`)
      }
    },
    subscribe: () => () => {},
    updateTerminalSubscriptionViewport: () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => null,
    getLastInboundAt: () => null,
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }
  return { client, requests }
}

let renderer: ReactTestRenderer | undefined
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = undefined
  pickImages.mockReset()
  pickFiles.mockReset()
})

function mountAttachment(client: RpcClient) {
  const activeHandleRef = { current: 'first-terminal' }
  const activeTabIdRef = { current: 'first-tab' }
  let current: ReturnType<typeof useMobileImageAttachment>
  function Harness({ connectedClient }: { connectedClient: RpcClient }) {
    current = useMobileImageAttachment({
      client: connectedClient,
      activeHandle: activeHandleRef.current,
      activeHandleRef,
      activeTabId: activeTabIdRef.current,
      activeTabIdRef,
      canSend: true,
      connState: 'connected',
      deviceTokenRef: { current: null },
      getActiveWorktreeConnectionId: async () => null,
      showToast: () => {},
      onError: () => {},
      onUploadStart: () => {}
    })
    return null
  }
  act(() => {
    renderer = create(createElement(Harness, { connectedClient: client }))
  })
  return {
    current: () => current,
    update({ tab = 'first-tab', terminal = 'first-terminal', connectedClient = client } = {}) {
      activeTabIdRef.current = tab
      activeHandleRef.current = terminal
      act(() => renderer!.update(createElement(Harness, { connectedClient })))
    }
  }
}

it('admits one attachment from chooser through upload and accepts a fresh File after cancellation', async () => {
  const photo = Promise.withResolvers<readonly PickedMobileImage[]>()
  const upload = Promise.withResolvers<RpcResponse>()
  const { client, requests } = recordingClient(() => upload.promise)
  const dock = mountAttachment(client)
  pickImages.mockReturnValueOnce(yieldFrom(photo.promise))
  pickFiles.mockImplementation(() => yieldFrom(Promise.resolve([pickedFile])))

  let choosePhoto!: Promise<void>
  let overlap!: Promise<void>
  act(() => {
    const { attachImage } = dock.current()
    choosePhoto = attachImage('library')
    overlap = attachImage('files')
  })
  expect(pickImages.mock.calls).toEqual([['library']])
  await act(async () => {
    photo.resolve([])
    await Promise.all([choosePhoto, overlap])
  })
  expect(requests).toEqual([])

  let attachFile!: Promise<void>
  await act(async () => {
    attachFile = dock.current().attachImage('files')
  })
  expect(dock.current().isAttaching).toBe(true)
  expect(requests.at(-1)).toBe('clipboard.commitImageUpload')
  act(() => {
    overlap = dock.current().attachImage('library')
  })
  expect(pickImages.mock.calls).toEqual([['library']])
  expect(pickFiles).toHaveBeenCalledTimes(1)
  await act(async () => {
    upload.resolve(ok('/tmp/fixture.txt'))
    await Promise.all([attachFile, overlap])
  })
  expect(requests.filter((method) => method === 'terminal.send')).toEqual(['terminal.send'])
  expect(dock.current().isAttachmentBusy).toBe(false)
})

it.each(['tab', 'handle', 'client'] as const)(
  'drops a chooser result after its %s changes even after returning to the original context',
  async (changed) => {
    const old = recordingClient()
    const another = recordingClient()
    const picker = Promise.withResolvers<readonly PickedMobileFile[]>()
    pickFiles.mockReturnValue(yieldFrom(picker.promise))
    const dock = mountAttachment(old.client)
    let attach!: Promise<void>
    act(() => {
      attach = dock.current().attachImage('files')
    })

    dock.update({
      tab: changed === 'tab' ? 'second-tab' : undefined,
      terminal: changed === 'handle' ? 'second-terminal' : undefined,
      connectedClient: changed === 'client' ? another.client : undefined
    })
    dock.update()
    await act(async () => {
      picker.resolve([pickedFile])
      await attach
    })
    expect([...old.requests, ...another.requests]).toEqual([])
    expect(dock.current().isAttachmentBusy).toBe(false)
  }
)
