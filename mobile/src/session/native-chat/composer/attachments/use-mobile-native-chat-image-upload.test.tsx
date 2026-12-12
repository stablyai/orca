// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type * as MobileClipboardImage from '../../../../files/attachments/mobile-clipboard-image'
import type * as MobileAgentImageFit from '../../../../files/attachments/mobile-agent-image-fit'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  addMobileNativeChatDraftImages,
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { useMobileNativeChatImageUpload } from './use-mobile-native-chat-image-upload'

// Two picks can overlap: a second attach() starts while the first picture is still uploading. These
// tests drive the hook's real attach() through the real uploader and hold saves open to pin the
// reservation invariants across overlapping picks, multi-photo picks, failures, and draft moves.

type Deferred = { promise: Promise<void>; resolve: () => void }
function deferred(): Deferred {
  let resolve = (): void => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

const pickImages = vi.hoisted(() => vi.fn())
const fitMobileAgentImagesMock = vi.hoisted(() =>
  vi.fn<(image: PickedMobileImage, maxImages?: number) => Promise<PickedMobileImage[]>>()
)
vi.mock('../../../../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages })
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
const fakeStore = vi.hoisted(() => {
  const rows = new Map<string, string>()
  const state = { refuseWrites: false }
  return {
    rows,
    state,
    store: {
      available: () => true,
      read: async (_table: string, keys: readonly string[]) => ({
        status: 'ok' as const,
        values: keys.map((key) => rows.get(key) ?? null)
      }),
      write: async (_table: string, ops: readonly { key: string; value: string | null }[]) => {
        if (state.refuseWrites) {
          return { written: false as const, refusal: 'unavailable' as const }
        }
        for (const op of ops) {
          if (op.value === null) {
            rows.delete(op.key)
          } else {
            rows.set(op.key, op.value)
          }
        }
        return { written: true as const }
      }
    }
  }
})
vi.mock('../../../../mobile-web-shell/bridge/page-storage/page-device-store', () => ({
  readPageDeviceStore: () => fakeStore.store
}))
vi.mock('../../../../files/attachments/mobile-agent-image-fit', async (importOriginal) => ({
  ...(await importOriginal<typeof MobileAgentImageFit>()),
  fitMobileAgentImages: fitMobileAgentImagesMock
}))

const save = vi.mocked(saveMobileClipboardImageAsTempFile)
// Only read as a truthy gate: the host save and fitting are stubbed.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook never calls into client here
const client = {} as RpcClient
const picked: PickedMobileImage = { base64: 'QUJD', mime: 'image/png' }

let root: Root | undefined
let container: HTMLElement | undefined
let scopeSeq = 0

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  container?.remove()
  container = undefined
  pickImages.mockReset()
  fitMobileAgentImagesMock.mockReset()
  save.mockReset()
})

function fillDraft(scope: string, count: number): void {
  for (let index = 0; index < count; index += 1) {
    addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(scope), [
      { path: `/tmp/chip-${scope}-${index}.png`, previewUri: 'data:image/png;base64,QUJD' }
    ])
  }
}

async function mountAttach(
  scopeOverride?: string,
  connState: 'connected' | 'disconnected' = 'connected'
) {
  const scope = scopeOverride ?? `upload-race-${++scopeSeq}`
  const toasts: string[] = []
  let current: ReturnType<typeof useMobileNativeChatImageUpload> | undefined

  function Harness() {
    current = useMobileNativeChatImageUpload({
      client,
      activeHandleRef: { current: 'terminal-1' },
      getActiveWorktreeConnectionId: async () => null,
      connState,
      scopeKey: scope,
      structuredNativeChat: true,
      showToast: (message) => toasts.push(message),
      onImagesUploaded: addMobileNativeChatDraftImages
    })
    return null
  }

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<Harness />))
  fitMobileAgentImagesMock.mockImplementation(async (image) => [image])
  pickImages.mockImplementation(() =>
    (async function* () {
      yield picked
    })()
  )
  return {
    scope,
    toasts,
    attach: () => current!.attachImage('library')
  }
}

describe('slot reservations across selections and overlapping picks', () => {
  it('counts the tiles another pick is still uploading against the slots left', async () => {
    const mounted = await mountAttach()
    fillDraft(mounted.scope, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1)
    const firstSaveStarted = deferred()
    const finishFirstSave = deferred()
    save.mockImplementationOnce(async (_client, data) => {
      firstSaveStarted.resolve()
      await finishFirstSave.promise
      return data
    })

    let first!: Promise<void>
    await act(async () => {
      first = mounted.attach()
      await firstSaveStarted.promise
      await mounted.attach()
      finishFirstSave.resolve()
      await first
    })

    expect(save).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftInputs(mounted.scope).images).toHaveLength(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    )
    expect(mounted.toasts).toEqual([
      'Up to {{max}} images per message. Remove other images or split the screenshot.'
    ])
  })

  it('keeps two normal images in one selection within the limit without reading the second photo', async () => {
    const mounted = await mountAttach()
    fillDraft(mounted.scope, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1)
    let yielded = 0
    let closed = false
    pickImages.mockImplementationOnce(() =>
      (async function* () {
        try {
          yielded += 1
          yield { base64: 'Zmlyc3Q=', mime: 'image/png', hasMore: true }
          yielded += 1
          yield { base64: 'c2Vjb25k', mime: 'image/png' }
        } finally {
          closed = true
        }
      })()
    )
    save.mockImplementation(async (_client, data) => data)

    await act(async () => {
      await mounted.attach()
    })

    expect(yielded).toBe(1)
    expect(closed).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftInputs(mounted.scope).images).toHaveLength(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    )
    expect(mounted.toasts).toEqual([
      'Up to {{max}} images per message. Remove other images or split the screenshot.'
    ])
  })

  it('refuses before opening the picker when the draft is already at the image limit', async () => {
    const mounted = await mountAttach()
    fillDraft(mounted.scope, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)

    await act(async () => {
      await mounted.attach()
    })

    expect(pickImages).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(mounted.toasts).toEqual([
      'Up to {{max}} images per message. Remove other images or split the screenshot.'
    ])
  })

  it('reserves only actual demand so overlapping picks both succeed when space remains', async () => {
    const mounted = await mountAttach()
    const firstSaveStarted = deferred()
    const finishFirstSave = deferred()
    save
      .mockImplementationOnce(async (_client, data) => {
        firstSaveStarted.resolve()
        await finishFirstSave.promise
        return `${data}-1`
      })
      .mockImplementationOnce(async (_client, data) => `${data}-2`)

    await act(async () => {
      const first = mounted.attach()
      await firstSaveStarted.promise
      await mounted.attach()
      finishFirstSave.resolve()
      await first
    })

    expect(save).toHaveBeenCalledTimes(2)
    expect(readMobileNativeChatDraftInputs(mounted.scope).images).toHaveLength(2)
    expect(mounted.toasts).toEqual([])
  })

  it('keeps buffered tiles counted while a later tile fails so an overlapping pick cannot overshoot', async () => {
    const mounted = await mountAttach()
    fillDraft(mounted.scope, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 2)
    fitMobileAgentImagesMock
      .mockResolvedValueOnce([
        { base64: 'dGlsZTE=', mime: 'image/jpeg' },
        { base64: 'dGlsZTI=', mime: 'image/jpeg' }
      ])
      .mockResolvedValueOnce([
        { base64: 'YjE=', mime: 'image/jpeg' },
        { base64: 'YjI=', mime: 'image/jpeg' }
      ])
    const secondTileStarted = deferred()
    const failSecondTile = deferred()
    save
      .mockImplementationOnce(async (_client, data) => data)
      .mockImplementationOnce(async () => {
        secondTileStarted.resolve()
        await failSecondTile.promise
        throw new Error('upload failed')
      })

    await act(async () => {
      const first = mounted.attach()
      await secondTileStarted.promise
      await mounted.attach()
      failSecondTile.resolve()
      await first
    })

    expect(readMobileNativeChatDraftInputs(mounted.scope).images).toHaveLength(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1
    )
    expect(mounted.toasts).toEqual([
      'Up to {{max}} images per message. Remove other images or split the screenshot.',
      'Attach failed'
    ])
  })

  it('refuses to publish a tile when the draft redirects to a full destination mid-save', async () => {
    const editScope = `upload-edit-${++scopeSeq}`
    const chatScope = `upload-chat-${++scopeSeq}`
    fillDraft(editScope, 1)
    fillDraft(chatScope, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1)
    const mounted = await mountAttach(editScope)
    const saveStarted = deferred()
    const finishSave = deferred()
    save.mockImplementationOnce(async (_client, data) => {
      saveStarted.resolve()
      await finishSave.promise
      return data
    })

    await act(async () => {
      const pending = mounted.attach()
      await saveStarted.promise
      closeMobileNativeChatEditInputs(editScope, chatScope)
      finishSave.resolve()
      await pending
    })

    expect(readMobileNativeChatDraftInputs(chatScope).images).toHaveLength(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    )
    expect(mounted.toasts).toEqual([
      'Up to {{max}} images per message. Remove other images or split the screenshot.'
    ])
  })

  it('revalidates previously buffered tiles when a multi-tile upload redirects onto a nearly full draft', async () => {
    const editScope = `upload-edit-multi-${++scopeSeq}`
    const chatScope = `upload-chat-multi-${++scopeSeq}`
    fillDraft(chatScope, AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1)
    const mounted = await mountAttach(editScope)
    fitMobileAgentImagesMock.mockResolvedValueOnce([
      { base64: 'dDE=', mime: 'image/jpeg' },
      { base64: 'dDI=', mime: 'image/jpeg' },
      { base64: 'dDM=', mime: 'image/jpeg' }
    ])
    const thirdStarted = deferred()
    const finishThird = deferred()
    save
      .mockImplementationOnce(async (_client, data) => data)
      .mockImplementationOnce(async (_client, data) => data)
      .mockImplementationOnce(async (_client, data) => {
        thirdStarted.resolve()
        await finishThird.promise
        return data
      })

    await act(async () => {
      const pending = mounted.attach()
      await thirdStarted.promise
      closeMobileNativeChatEditInputs(editScope, chatScope)
      finishThird.resolve()
      await pending
    })

    expect(readMobileNativeChatDraftInputs(chatScope).images).toHaveLength(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    )
    expect(mounted.toasts).toEqual([
      'Up to {{max}} images per message. Remove other images or split the screenshot.'
    ])
  })
})

describe('local copies of a tab composer’s picks', () => {
  const tabScope = () => `host\0wt-${++scopeSeq}\0tab`

  it('keeps an offline pick on the phone as a waiting chip instead of dropping it', async () => {
    const mounted = await mountAttach(tabScope(), 'disconnected')
    await act(async () => {
      await mounted.attach()
    })
    expect(save).not.toHaveBeenCalled()
    expect(readMobileNativeChatDraftInputs(mounted.scope).images).toEqual([
      expect.objectContaining({ path: '', uploadState: 'waiting', durable: true })
    ])
    expect(mounted.toasts).toEqual([])
  })

  it('still uploads an online pick when the store refuses the write, keeping it in memory (C4)', async () => {
    fakeStore.state.refuseWrites = true
    try {
      const mounted = await mountAttach(tabScope())
      save.mockResolvedValue('/host/picked.png')
      await act(async () => {
        await mounted.attach()
      })
      expect(save).toHaveBeenCalledTimes(1)
      expect(readMobileNativeChatDraftInputs(mounted.scope).images).toEqual([
        expect.objectContaining({
          path: '/host/picked.png',
          uploadState: 'uploaded',
          durable: false
        })
      ])
    } finally {
      fakeStore.state.refuseWrites = false
    }
  })
})
