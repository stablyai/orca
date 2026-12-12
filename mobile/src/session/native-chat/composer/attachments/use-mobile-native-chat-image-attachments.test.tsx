// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type * as MobileClipboardImage from '../../../../files/attachments/mobile-clipboard-image'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import type { ConnectionState } from '../../../../transport/connection/connection-state'
import {
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import type { PendingNativeChatImage } from './mobile-native-chat-image-attachment'
import {
  useMobileNativeChatImageAttachments,
  type MobileNativeChatImageAttachments
} from './use-mobile-native-chat-image-attachments'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('../../../../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages: vi.fn() })
}))
vi.mock('../../../../platform/clipboard/clipboard', () => ({
  useClipboardReader: () => ({ readImages: async () => [] })
}))
vi.mock('../../../../i18n/mobile-i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('../../../../files/attachments/mobile-clipboard-image', async (importOriginal) => ({
  ...(await importOriginal<typeof MobileClipboardImage>()),
  saveMobileClipboardImageAsTempFile: vi.fn()
}))
vi.mock('../../../../files/attachments/mobile-local-image-cache', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mobileLocalImageCache: {
    read: async () => ({ status: 'ok', mime: 'image/png', base64: 'QUJD', thumbnailUri: '' }),
    readManifest: async () => ({
      status: 'ok',
      manifest: { thumbnailUri: 'data:image/jpeg;base64,AA==' }
    }),
    remove: async () => {},
    setHostHooks: () => {}
  }
}))

const save = vi.mocked(saveMobileClipboardImageAsTempFile)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only read as a truthy gate; uploads are stubbed
const client = {} as RpcClient

let root: Root | undefined
let container: HTMLElement | undefined
let seq = 0

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container?.remove()
  save.mockReset()
})

function chip(
  id: string,
  uploadState: PendingNativeChatImage['uploadState']
): PendingNativeChatImage {
  return { id, path: '', previewUri: '', cacheId: `cache-${id}`, uploadState }
}

function mount(scope: string, connState: ConnectionState) {
  let current: MobileNativeChatImageAttachments | undefined
  const baseSend = vi.fn(async () => 'accepted' as const)
  const onSendError = vi.fn()
  function Harness({ conn }: { conn: ConnectionState }) {
    current = useMobileNativeChatImageAttachments({
      client,
      activeHandleRef: { current: null },
      deviceTokenRef: { current: null },
      getActiveWorktreeConnectionId: async () => null,
      connState: conn,
      scopeKey: scope,
      enabled: conn === 'connected',
      showToast: () => {},
      onSendError,
      baseSend,
      structuredNativeChat: true,
      readSeededLaunchDraft: () => null
    })
    return null
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<Harness conn={connState} />))
  return {
    rerender: async (conn: ConnectionState) => {
      await act(async () => root!.render(<Harness conn={conn} />))
    },
    current: () => current!,
    baseSend,
    onSendError
  }
}

const settle = () => act(async () => {})

describe('cached chips reaching the host (C1)', () => {
  it('uploads a waiting chip that lands while already connected, as a restore or queue edit brings it', async () => {
    const scope = `host\0wt-${++seq}\0tab`
    save.mockResolvedValue('/host/restored.png')
    mount(scope, 'connected')
    await act(async () => {
      updateMobileNativeChatDraftInputs(scope, (inputs) => ({
        ...inputs,
        images: [chip('a', 'waiting')]
      }))
    })
    await settle()
    expect(save).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftInputs(scope).images[0]).toMatchObject({
      path: '/host/restored.png',
      uploadState: 'uploaded',
      previewUri: 'data:image/jpeg;base64,AA=='
    })
  })

  it('retries a failed chip only when the chat comes back, never on its own edits', async () => {
    const scope = `host\0wt-${++seq}\0tab`
    save.mockResolvedValue('/host/retried.png')
    const mounted = mount(scope, 'connected')
    await act(async () => {
      updateMobileNativeChatDraftInputs(scope, (inputs) => ({
        ...inputs,
        images: [chip('f', 'failed')]
      }))
    })
    await settle()
    expect(save).not.toHaveBeenCalled()

    await mounted.rerender('disconnected')
    await mounted.rerender('connected')
    await settle()
    expect(save).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftInputs(scope).images[0]).toMatchObject({
      path: '/host/retried.png'
    })
  })

  it('refuses to send a chip that has no host path yet', async () => {
    const scope = `host\0wt-${++seq}\0tab`
    const mounted = mount(scope, 'disconnected')
    await act(async () => {
      updateMobileNativeChatDraftInputs(scope, (inputs) => ({
        ...inputs,
        images: [chip('w', 'waiting')]
      }))
    })
    let sent: boolean | undefined
    await act(async () => {
      sent = await mounted.current().sendNativeChat('hi')
    })
    expect(sent).toBe(false)
    expect(mounted.baseSend).not.toHaveBeenCalled()
    expect(mounted.onSendError).toHaveBeenCalled()
  })
})
