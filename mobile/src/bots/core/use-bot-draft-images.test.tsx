// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../src/shared/agent-session/agent-session-attachments'
import {
  addMobileNativeChatDraftImages,
  closeMobileNativeChatEditInputs,
  mobileNativeChatDraftDestination,
  subscribeMobileNativeChatDraftInputs
} from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { MobileImageCountError } from '../../files/attachments/mobile-agent-image-fit'
import type * as MobileAgentImageFit from '../../files/attachments/mobile-agent-image-fit'
import type {
  MediaPicker,
  PickedMobileImage
} from '../../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

// The bot draft is the one composer that used to decline a long screenshot outright. These tests drive
// the hook's real attach() with the page's canvas and the host upload stubbed out, and pin the pieces a
// tile-per-chip draft has to get right: one chip per tile, markers in chip order, sequential upload,
// atomic withdrawal on failure, and count-limit refusal.

const pickImages = vi.hoisted(() => vi.fn<MediaPicker['pickImages']>())
const fitMobileAgentImagesMock = vi.hoisted(() =>
  vi.fn<(image: PickedMobileImage, maxImages?: number) => Promise<PickedMobileImage[]>>()
)
const uploadAttachmentMock = vi.hoisted(() =>
  vi.fn<
    (
      client: RpcClient,
      args: { sessionId: string; name: string; base64: string }
    ) => Promise<{ path: string; name: string; byteLength: number }>
  >()
)

vi.mock('../../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages })
}))
vi.mock('../../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../../files/attachments/mobile-agent-image-fit', async (importOriginal) => ({
  ...(await importOriginal<typeof MobileAgentImageFit>()),
  fitMobileAgentImages: fitMobileAgentImagesMock
}))
vi.mock('../../files/attachments/mobile-agent-session-attachment-upload', () => ({
  uploadMobileAgentSessionAttachment: uploadAttachmentMock
}))

// Valid JPEG SOI bytes so imageFormat detects image/jpeg for tiled chips.
const JPEG_BASE64 = '/9j/4AAQSkZJRgABAQAAAQABAAD/'
const picked: PickedMobileImage = { base64: JPEG_BASE64, mime: 'image/jpeg' }
// Only read as a truthy gate: uploadMobileAgentSessionAttachment is mocked above.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook never calls into client here
const client = {} as RpcClient

let root: Root | undefined
let container: HTMLElement | undefined
let keySeq = 0

afterEach(() => {
  if (root) {
    act(() => root!.unmount())
  }
  root = undefined
  container?.remove()
  container = undefined
  pickImages.mockReset()
  fitMobileAgentImagesMock.mockReset()
  uploadAttachmentMock.mockReset()
  vi.unstubAllGlobals()
})

function tiles(count: number): PickedMobileImage[] {
  return Array.from({ length: count }, (_, index) => ({
    base64: `${JPEG_BASE64}${index}`,
    mime: 'image/jpeg'
  }))
}

async function mountAttach(options: { draftKey?: string; markersInText?: boolean } = {}) {
  const { useBotDraftImages } = await import('./use-bot-draft-images')
  const key = options.draftKey ?? `draft-test-${++keySeq}`
  let text = ''
  const toasts: string[] = []
  let current: ReturnType<typeof useBotDraftImages> | undefined

  function Harness() {
    current = useBotDraftImages({
      client,
      draftKey: key,
      sessionId: 'session-1',
      editText: (change) => {
        text = change(text)
      },
      showToast: (message) => toasts.push(message),
      ...(options.markersInText !== undefined ? { markersInText: options.markersInText } : {})
    })
    return null
  }

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<Harness />))
  return {
    key,
    attach: () => act(async () => current!.attach()),
    images: () => current!.images,
    text: () => text,
    toasts
  }
}

async function* streamPhotos(...items: PickedMobileImage[]) {
  for (const item of items) {
    yield item
  }
}

it('adds one chip and one numbered marker for every tile of a long screenshot', async () => {
  pickImages.mockImplementation(() => streamPhotos(picked))
  fitMobileAgentImagesMock.mockResolvedValue(tiles(3))
  uploadAttachmentMock.mockImplementation(async (_client, { base64 }) => ({
    path: `/tmp/${base64.slice(-1)}.jpg`,
    name: 'image.jpg',
    byteLength: 4
  }))
  const draft = await mountAttach()

  await draft.attach()

  expect(draft.images().map(({ path }) => path)).toEqual(['/tmp/0.jpg', '/tmp/1.jpg', '/tmp/2.jpg'])
  // Markers count up with the chips, so the words name the third tile [Image #3], not a repeat of #1.
  expect(draft.text()).toBe('[Image #1] [Image #2] [Image #3] ')
  expect(draft.toasts).toEqual([])
})

it('uploads 10 tiles sequentially so a tall screenshot never hits the host 8-upload cap', async () => {
  pickImages.mockImplementation(() => streamPhotos(picked))
  fitMobileAgentImagesMock.mockResolvedValue(tiles(10))
  let inFlight = 0
  let maxInFlight = 0
  uploadAttachmentMock.mockImplementation(async (_client, { base64 }) => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await Promise.resolve()
    inFlight -= 1
    return { path: `/tmp/${base64.slice(-1)}.jpg`, name: 'image.jpg', byteLength: 4 }
  })
  const draft = await mountAttach({ markersInText: false })
  let storeUpdates = 0
  const unsubscribe = subscribeMobileNativeChatDraftInputs(draft.key, () => {
    storeUpdates += 1
  })

  await draft.attach()
  unsubscribe()

  expect(maxInFlight).toBe(1)
  expect(storeUpdates).toBe(2)
  expect(draft.images()).toHaveLength(10)
  expect(draft.text()).toBe('')
  expect(draft.toasts).toEqual([])
})

it('withdraws the whole pick when one of its tiles fails, leaving no partial screenshot', async () => {
  pickImages.mockImplementation(() => streamPhotos(picked))
  fitMobileAgentImagesMock.mockResolvedValue(tiles(3))
  let uploads = 0
  uploadAttachmentMock.mockImplementation(async () => {
    uploads += 1
    if (uploads === 2) {
      throw new Error('upload failed')
    }
    return { path: `/tmp/tile-${uploads}.jpg`, name: 'image.jpg', byteLength: 4 }
  })
  const draft = await mountAttach()

  await draft.attach()

  expect(draft.images()).toHaveLength(0)
  expect(draft.text()).toBe('')
  expect(draft.toasts).toEqual(['Attach failed'])
})

it('declines a pick whose tiles would pass the slots left, with the limit wording', async () => {
  pickImages.mockImplementation(() => streamPhotos(picked))
  fitMobileAgentImagesMock.mockRejectedValue(new MobileImageCountError())
  const draft = await mountAttach()

  await draft.attach()

  expect(draft.images()).toHaveLength(0)
  expect(draft.toasts).toEqual([
    'Up to {{max}} images per message. Remove other images or split the screenshot.'
  ])
})

it('leaves a single photo out of a draft that already holds the limit', async () => {
  const scope = `draft-full-${++keySeq}`
  for (let index = 0; index < AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT; index += 1) {
    addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(scope), [
      { path: '/tmp/tile.jpg', previewUri: 'data:image/jpeg;base64,QUJD' }
    ])
  }
  pickImages.mockImplementation(() => streamPhotos(picked))
  fitMobileAgentImagesMock.mockResolvedValue([picked])
  uploadAttachmentMock.mockResolvedValue({
    path: '/tmp/tile.jpg',
    name: 'image.jpg',
    byteLength: 4
  })
  const draft = await mountAttach({ draftKey: scope })

  await draft.attach()

  expect(draft.images()).toHaveLength(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)
  expect(pickImages).not.toHaveBeenCalled()
  expect(uploadAttachmentMock).not.toHaveBeenCalled()
  expect(draft.toasts).toEqual([
    'Up to {{max}} images per message. Remove other images or split the screenshot.'
  ])
})

it('stops reading remaining multi-selected photos once the draft reaches the limit', async () => {
  const scope = `draft-almost-full-${++keySeq}`
  for (let index = 0; index < AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1; index += 1) {
    addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(scope), [
      { path: `/tmp/existing-${index}.jpg`, previewUri: 'data:image/jpeg;base64,QUJD' }
    ])
  }
  let yielded = 0
  let closed = false
  pickImages.mockImplementation(() =>
    (async function* () {
      try {
        for (let i = 0; i < 6; i += 1) {
          yielded += 1
          yield i < 5 ? { ...picked, hasMore: true } : picked
        }
      } finally {
        closed = true
      }
    })()
  )
  fitMobileAgentImagesMock.mockImplementation(async (_img, maxImages) => {
    if ((maxImages ?? 20) < 1) {
      throw new MobileImageCountError()
    }
    return [picked]
  })
  uploadAttachmentMock.mockResolvedValue({
    path: '/tmp/final.jpg',
    name: 'image.jpg',
    byteLength: 4
  })
  const draft = await mountAttach({ draftKey: scope })

  await draft.attach()

  expect(draft.images()).toHaveLength(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)
  expect(yielded).toBe(1)
  expect(closed).toBe(true)
  expect(draft.toasts).toEqual([
    'Up to {{max}} images per message. Remove other images or split the screenshot.'
  ])
})

it('stops without editing text or uploading if the draft closes while fitting', async () => {
  const scope = `draft-closed-${++keySeq}`
  pickImages.mockImplementation(() => streamPhotos(picked))
  fitMobileAgentImagesMock.mockImplementation(async () => {
    closeMobileNativeChatEditInputs(scope, undefined, [], true)
    return tiles(2)
  })
  const draft = await mountAttach({ draftKey: scope })

  await draft.attach()

  expect(uploadAttachmentMock).not.toHaveBeenCalled()
  expect(draft.text()).toBe('')
  expect(draft.toasts).toEqual([])
})
