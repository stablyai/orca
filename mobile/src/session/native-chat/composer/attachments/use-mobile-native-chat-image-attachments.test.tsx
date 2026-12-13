import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { useImageRetrying } from './mobile-native-chat-image-retry-cache'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { markRpcDeliveryUnknown } from '../../../../transport/rpc/rpc-delivery-ambiguity'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import { publishPageDeviceStore } from '../../../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  closeMobileNativeChatEditInputs,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  mobileNativeChatDraftDestination
} from '../drafts/mobile-native-chat-draft-inputs'
import { createNativeChatDraftImageReservation } from '../drafts/mobile-native-chat-draft-image-reservations'
import {
  useMobileNativeChatImageAttachments,
  type MobileNativeChatImageAttachments
} from './use-mobile-native-chat-image-attachments'

const pickImages = vi.hoisted(() => vi.fn())
const fit = vi.hoisted(() => vi.fn())
vi.mock('../../../../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages })
}))
vi.mock('../../../../platform/clipboard/clipboard', () => ({
  useClipboardReader: () => ({
    contents: async () => ({ image: true }),
    readImage: async () => ({ data: 'YQ' })
  })
}))
vi.mock('../../../../files/attachments/mobile-agent-image-fit', async (original) => ({
  ...(await original()),
  fitMobileAgentImages: fit
}))
vi.mock('../../../../files/attachments/mobile-clipboard-image', async (original) => ({
  ...(await original()),
  saveMobileClipboardImageAsTempFile: vi.fn()
}))
vi.mock('../../../../i18n/mobile-i18n', () => ({ translate: (_key: string, copy: string) => copy }))
const save = vi.mocked(saveMobileClipboardImageAsTempFile)
const client = createFakeRpcClient()
const showToast = vi.fn()
const baseSend = vi.fn<Parameters<typeof useMobileNativeChatImageAttachments>[0]['baseSend']>()
const scope = 'retry-tab'
let chat: MobileNativeChatImageAttachments
let root: ReactTestRenderer
let busy = false
function Harness({ offline = false, tab = scope, host = client, reconnecting = false }) {
  chat = useMobileNativeChatImageAttachments({
    client: offline ? null : host,
    connState: offline ? 'disconnected' : reconnecting ? 'reconnecting' : 'connected',
    scopeKey: tab,
    activeHandleRef: { current: null },
    deviceTokenRef: { current: null },
    structuredNativeChat: !offline,
    enabled: true,
    showToast,
    baseSend,
    onSendError: vi.fn(),
    getActiveWorktreeConnectionId: async () => null,
    readSeededLaunchDraft: () => null
  })
  busy = useImageRetrying(chat.attachments[0]?.id ?? '')
  return null
}
async function mount(offline = false) {
  pickImages.mockReturnValue([{ base64: 'YQ' }])
  fit.mockImplementation((image) => [image])
  act(() => {
    root = create(<Harness offline={offline} />)
  })
  await act(async () => chat.attachImage('library'))
}
afterEach(() => {
  act(() => root.unmount())
  closeMobileNativeChatEditInputs(scope)
  publishPageDeviceStore(null)
  vi.resetAllMocks()
})
it('stages Photos and clipboard images without a client or handle, reporting only overflow', async () => {
  await mount(true)
  await act(async () => chat.attachImage({ file: null }))
  expect(chat.attachments.map((i) => i.local?.bytes)).toEqual(['YQ==', 'YQ=='])
  expect(save).not.toHaveBeenCalled()
  expect(showToast).not.toHaveBeenCalled()
  const big = { base64: 'A'.repeat(24 * 1024 * 1024) }
  fit.mockReturnValue([big, big])
  await act(async () => chat.attachImage('library'))
  expect(showToast.mock.calls).toEqual([["Couldn't save image", 3000]])
})
it('replays an interrupted append before React commits the connected state', async () => {
  const real = await vi.importActual<
    typeof import('../../../../files/attachments/mobile-clipboard-image')
  >('../../../../files/attachments/mobile-clipboard-image')
  save.mockImplementationOnce(real.saveMobileClipboardImageAsTempFile)
  let connected = true
  const host = createFakeRpcClient({ getState: () => (connected ? 'connected' : 'reconnecting') })
  let starts = 0
  host.sendRequest = async (method) => {
    if (method === 'clipboard.startImageUpload') {
      return rpcSuccess('start', { uploadId: String(++starts) })
    }
    if (method === 'clipboard.appendImageUploadChunk' && starts === 1) {
      connected = false
      throw markRpcDeliveryUnknown(new Error('lost'))
    }
    return rpcSuccess('reply', method === 'clipboard.commitImageUpload' ? '/host/replayed' : {})
  }
  pickImages.mockReturnValue([{ base64: 'YWJj' }])
  fit.mockImplementation((image) => [image])
  act(() => {
    root = create(<Harness host={host} />)
  })
  let upload!: Promise<void>
  await act(async () => {
    upload = chat.attachImage('library')
  })
  expect(host.stateListeners()).toBe(1)
  act(() => root.update(<Harness host={host} reconnecting />))
  await act(async () => {
    connected = true
    host.pushState('connected')
    await upload
  })
  expect(starts).toBe(2)
  expect(chat.attachments[0]?.path).toBe('/host/replayed')
  expect(showToast).not.toHaveBeenCalled()
})
it('stages the remaining tiles after transport failure but surfaces deterministic refusals', async () => {
  save.mockRejectedValueOnce(new Error('refused'))
  await mount()
  expect(chat.attachments).toHaveLength(0)
  showToast.mockClear()
  fit.mockReturnValue([{ base64: 'YQ' }, { base64: 'Yg' }])
  save.mockRejectedValueOnce(markRpcDeliveryUnknown(new Error('lost')))
  await act(async () => chat.attachImage('library'))
  expect(chat.attachments.map((i) => i.local?.bytes)).toEqual(['YQ==', 'Yg=='])
  expect(save).toHaveBeenCalledTimes(2)
  expect(showToast).not.toHaveBeenCalled()
})
it('uses fresh undecorated inputs even from a stale send callback and never caches successful uploads', async () => {
  const write = vi.fn()
  publishPageDeviceStore({ available: () => true, read: vi.fn(), write })
  save.mockResolvedValue('/host/image')
  await mount()
  expect(write).not.toHaveBeenCalled()
  const send = chat.sendNativeChat
  const hold = createNativeChatDraftImageReservation(mobileNativeChatDraftDestination(scope))
  hold.add(1)
  expect(await send('command')).toBe(false)
  hold.release()
  save.mockRejectedValueOnce(markRpcDeliveryUnknown(new Error('disconnected')))
  publishPageDeviceStore(null)
  await act(async () => chat.attachImage('library'))
  expect(await send('blocked')).toBe(false)
  expect(baseSend).not.toHaveBeenCalled()
  await act(async () => chat.attachments[1]!.retry!())
  baseSend.mockResolvedValue('unknown')
  await act(async () => {
    await send('ready')
  })
  const intent = baseSend.mock.calls[0]![5]!
  expect(intent.carried?.images).toHaveLength(2)
  act(() => intent.onHandBack?.())
  for (const image of readMobileNativeChatDraftInputs(scope).images) {
    expect(Object.keys(image).sort()).toEqual(['id', 'path', 'previewUri'])
  }
})
it.each(['remove', 'replace', 'scope', 'host', 'remount'])(
  'ignores late retry after %s',
  async (change) => {
    await mount(true)
    act(() => root.update(<Harness />))
    const { promise, resolve } = Promise.withResolvers<string>()
    save.mockReturnValue(promise)
    const chip = chat.attachments[0]!
    let pending!: Promise<void>
    act(() => {
      pending = chip.retry!()
    })
    expect(busy).toBe(true)
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce())
    act(() => {
      if (change === 'remove') {
        chat.removeAttachment(chip.id)
      }
      if (change === 'replace') {
        updateMobileNativeChatDraftInputs(scope, (d) => ({
          ...d,
          images: [
            { id: chip.id, path: '', previewUri: '', local: { ...chip.local!, cacheId: 'other' } }
          ]
        }))
      }
      if (change === 'scope') {
        root.update(<Harness tab="elsewhere" />)
      }
      if (change === 'host') {
        root.update(<Harness host={createFakeRpcClient()} />)
      }
      if (change === 'remount') {
        root.update(<Harness key="new" />)
      }
    })
    if (change === 'remount') {
      await chat.attachments[0]!.retry!()
    }
    await act(async () => {
      resolve('/host/stale')
      await pending
    })
    expect(busy).toBe(false)
    expect(save).toHaveBeenCalledOnce()
    expect(readMobileNativeChatDraftInputs(scope).images[0]?.path).toBe(
      change === 'remove' ? undefined : ''
    )
  }
)
