// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT } from '../../../../../../src/shared/agent-session/agent-session-attachments'
import { saveMobileClipboardImageAsTempFile } from '../../../../files/attachments/mobile-clipboard-image'
import type { PickedMobileImage } from '../../../../platform/media-picking/media-picker-contract'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import {
  addMobileNativeChatDraftImages,
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs
} from '../drafts/mobile-native-chat-draft-inputs'
import { useMobileNativeChatImageUpload } from './use-mobile-native-chat-image-upload'

// Two picks can overlap: a second attach() starts while the first picture is still uploading. These
// tests drive the hook's real attach() through the real uploader and hold one save open, so the
// second pick lands in the gap between the first pick's slot check and its chip being published.

type Deferred = { promise: Promise<void>; resolve: () => void }
function deferred(): Deferred {
  let resolve = (): void => {}
  const promise = new Promise<void>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

const pickImages = vi.hoisted(() => vi.fn())
vi.mock('../../../../platform/media-picking/media-picker', () => ({
  useMediaPicker: () => ({ pickImages })
}))
vi.mock('../../../../platform/clipboard/clipboard', () => ({
  useClipboardReader: () => ({ readImages: async () => [] })
}))
vi.mock('../../../../i18n/mobile-i18n', () => ({
  translate: (_key: string, fallback: string) => fallback
}))
vi.mock('../../../../files/attachments/mobile-clipboard-image', () => ({
  saveMobileClipboardImageAsTempFile: vi.fn()
}))
vi.mock('../../../../files/attachments/mobile-agent-image-fit', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('../../../../files/attachments/mobile-agent-image-fit')
  >()),
  fitMobileAgentImages: async (image: PickedMobileImage) => [image]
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
  save.mockReset()
})

async function mountAttach() {
  const scope = `upload-race-${++scopeSeq}`
  let current: ReturnType<typeof useMobileNativeChatImageUpload> | undefined

  function Harness() {
    current = useMobileNativeChatImageUpload({
      client,
      activeHandleRef: { current: 'terminal-1' },
      getActiveWorktreeConnectionId: async () => null,
      connState: 'connected',
      scopeKey: scope,
      structuredNativeChat: true,
      showToast: () => {},
      onImagesUploaded: addMobileNativeChatDraftImages
    })
    return null
  }

  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(<Harness />))
  pickImages.mockImplementation(() =>
    (async function* () {
      yield picked
    })()
  )
  return {
    scope,
    // Called outside act(): two picks overlap here, and a second act() opened inside the first
    // never settles. The final flush below applies whatever the draft store queued.
    attach: () => current!.attachImage('library')
  }
}

describe('two picks landing together', () => {
  it('counts the tiles another pick is still uploading against the slots left', async () => {
    const mounted = await mountAttach()
    // One slot left: the pick that finishes first takes it, and the other must be refused rather
    // than land beside it and leave the draft one over the per-message limit.
    for (let index = 0; index < AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT - 1; index += 1) {
      addMobileNativeChatDraftImages(mobileNativeChatDraftDestination(mounted.scope), [
        { path: `/tmp/chip-${index}.png`, previewUri: 'data:image/png;base64,QUJD' }
      ])
    }
    const firstSaveStarted = deferred()
    const finishFirstSave = deferred()
    save.mockImplementationOnce(async (_client, data) => {
      firstSaveStarted.resolve()
      await finishFirstSave.promise
      return data
    })

    const first = mounted.attach()
    await firstSaveStarted.promise
    // The first pick holds the last slot while it saves; the second may not take it too.
    await mounted.attach()
    finishFirstSave.resolve()
    await act(async () => {
      await first
    })

    expect(save).toHaveBeenCalledTimes(1)
    expect(readMobileNativeChatDraftInputs(mounted.scope).images).toHaveLength(
      AGENT_SESSION_MESSAGE_IMAGE_MAX_COUNT
    )
  })
})
