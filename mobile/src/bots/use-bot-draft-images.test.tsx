// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_IMAGE_MAX_LONG_EDGE } from '../../../src/shared/clipboard/clipboard-image'
import {
  mobileNativeChatDraftDestination,
  addMobileNativeChatDraftImages
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../src/shared/agent-session/agent-session-attachments'
import { MobileImageCountError } from '../files/attachments/mobile-agent-image-fit'
import type {
  MediaPicker,
  PickedMobileImage
} from '../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

// The bot draft is the one composer that used to decline a long screenshot outright. These tests drive
// the hook's real attach() with the page's canvas and the host upload stubbed out, and pin the pieces a
// tile-per-chip draft has to get right: one chip per tile, markers in chip order, one pick withdrawn whole.

const pickImages = vi.hoisted(() => vi.fn<MediaPicker['pickImages']>())
vi.mock('../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages })
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (key: string, fallback: string) => fallback
}))

const picked: PickedMobileImage = { base64: 'QUJD', mime: 'image/png' }
// Only read as a truthy gate: every call that would use it is stubbed through fitImages/uploadTile.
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
  vi.unstubAllGlobals()
})

function tiles(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    ...picked,
    base64: `dGlsZQ${index}`
  }))
}

async function mountAttach(
  options: { fitTiles?: () => Promise<PickedMobileImage[]>; upload?: () => Promise<void> } = {}
) {
  const { useBotDraftImages } = await import('./use-bot-draft-images')
  const key = `draft-test-${++keySeq}`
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
      ...(options.fitTiles ? { fitImages: async () => options.fitTiles!() } : {}),
      ...(options.upload
        ? {
            uploadTile: async () => {
              await options.upload!()
              return { path: '/tmp/tile.png', name: 'tile.png', byteLength: 4 }
            }
          }
        : { uploadTile: async () => ({ path: '/tmp/tile.png', name: 'tile.png', byteLength: 4 }) })
    })
    return null
  }

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<Harness />))
  return {
    attach: () => act(async () => current!.attach()),
    images: () => current!.images,
    text: () => text,
    toasts
  }
}

async function* onePhoto() {
  yield picked
}

it('adds one chip and one numbered marker for every tile of a long screenshot', async () => {
  pickImages.mockImplementation(() => onePhoto())
  const draft = await mountAttach({ fitTiles: async () => tiles(3) })

  await draft.attach()

  expect(draft.images().map(({ path }) => path)).toEqual([
    '/tmp/tile.png',
    '/tmp/tile.png',
    '/tmp/tile.png'
  ])
  // Markers count up with the chips, so the words name the third tile [Image #3], not a repeat of #1.
  expect(draft.text()).toBe('[Image #1] [Image #2] [Image #3] ')
  expect(draft.toasts).toEqual([])
})

it('withdraws the whole pick when one of its tiles fails, leaving no partial screenshot', async () => {
  pickImages.mockImplementation(() => onePhoto())
  let uploads = 0
  const draft = await mountAttach({
    fitTiles: async () => tiles(3),
    upload: async () => {
      uploads += 1
      if (uploads === 2) {
        throw new Error('upload failed')
      }
    }
  })

  await draft.attach()

  expect(draft.images()).toHaveLength(0)
  expect(draft.text()).toBe('')
  expect(draft.toasts).toEqual(['Attach failed'])
})

it('declines a pick whose tiles would pass the slots left, with the limit wording', async () => {
  pickImages.mockImplementation(() => onePhoto())
  const draft = await mountAttach({
    fitTiles: async () => {
      throw new MobileImageCountError()
    }
  })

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
      { path: '/tmp/tile.png', previewUri: 'data:image/png;base64,QUJD' }
    ])
  }
  const { useBotDraftImages } = await import('./use-bot-draft-images')
  let current: ReturnType<typeof useBotDraftImages> | undefined
  const toasts: string[] = []
  function Harness() {
    current = useBotDraftImages({
      client,
      draftKey: scope,
      sessionId: 'session-1',
      editText: () => {},
      showToast: (message) => toasts.push(message),
      fitImages: async () => [picked],
      uploadTile: async () => ({ path: '/tmp/tile.png', name: 'tile.png', byteLength: 4 })
    })
    return null
  }
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<Harness />))
  pickImages.mockImplementation(() => onePhoto())

  await act(async () => current!.attach())

  expect(current!.images).toHaveLength(AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT)
  expect(toasts).toEqual([
    'Up to {{max}} images per message. Remove other images or split the screenshot.'
  ])
})

void AGENT_IMAGE_MAX_LONG_EDGE
