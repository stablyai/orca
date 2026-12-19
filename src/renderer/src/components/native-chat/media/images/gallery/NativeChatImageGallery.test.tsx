// @vitest-environment happy-dom

import { resolveObjectURL } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NativeChatImageAttachments } from '../NativeChatImageAttachments'
import { NativeChatMarkdownImage } from '../NativeChatMarkdownImage'
import * as thumbnailQueue from '../native-chat-image-thumbnail-queue'
import { NativeChatMarkdownImageOwnerContext } from '../native-chat-markdown-image-owner'
import {
  NativeChatGalleryCoveredFocusContext,
  NativeChatGalleryMessageContext
} from './native-chat-image-gallery-context'
import { NativeChatImageGallery } from './NativeChatImageGallery'
import { readLocalImagePreview } from '@/components/editor/document-images/local-image-src-reader'
import { revokeAllPendingBlobUrls } from '@/components/editor/document-images/local-image-blob-revocation'
import {
  blobUrlCache,
  invalidateLocalImageCache,
  resetLocalImageCacheState
} from '@/components/editor/document-images/local-image-src-cache'
import { clearApprovedRemoteChatImageUrlsForTest } from '../../../../../../../shared/native-chat/media/remote-chat-image-url'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

vi.mock('@/components/editor/document-images/local-image-src-reader', () => ({
  readLocalImagePreview: vi.fn()
}))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

const LOCAL: RuntimeFileOperationArgs = {
  target: { kind: 'local' },
  worktreeId: 'w',
  worktreePath: '/w'
}

beforeEach(() => {
  // No observer: every tile counts as near the viewport and shows its image.
  vi.stubGlobal('IntersectionObserver', undefined)
  // happy-dom cannot fetch blob URLs. Read the actual fixture bytes from Node's URL registry.
  vi.stubGlobal('fetch', async (url: string) => {
    const blob = resolveObjectURL(url)
    return { ok: Boolean(blob), blob: async () => blob }
  })
  const rect = new DOMRect(0, 0, 80, 80)
  const rects: DOMRectList = {
    length: 1,
    0: rect,
    item: (index) => (index === 0 ? rect : null),
    [Symbol.iterator]: () => [rect][Symbol.iterator]()
  }
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue(rects)
})

afterEach(() => {
  cleanup()
  resetLocalImageCacheState()
  clearApprovedRemoteChatImageUrlsForTest()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const OWNER = { fileLinkContext: null, runtimeContext: null, isVisible: true, sessionId: 'session' }

function image(name: string, url = `https://example.invalid/${name}`) {
  return { type: 'image-ref' as const, url, alt: name }
}

type Message = {
  id: string | null
  images: (ReturnType<typeof image> | { type: 'image-ref'; path: string })[]
}

const coveringView = () => document.getElementById('covering-view')

function Chat({
  messages,
  loaded = messages.flatMap(({ id }) => (id ? [id] : [])),
  covered = false
}: {
  messages: Message[]
  loaded?: string[]
  /** A subagent view drawn over the list, which makes it inert. */
  covered?: boolean
}): React.JSX.Element {
  return (
    <NativeChatMarkdownImageOwnerContext value={OWNER}>
      <NativeChatGalleryCoveredFocusContext value={coveringView}>
        <NativeChatImageGallery loadedMessageIds={new Set(loaded)}>
          <div inert={covered} data-native-chat-gallery-root="">
            {messages.map((message, at) => (
              <NativeChatGalleryMessageContext key={at} value={message.id}>
                <NativeChatImageAttachments blocks={message.images} runtimeContext={LOCAL} />
              </NativeChatGalleryMessageContext>
            ))}
          </div>
        </NativeChatImageGallery>
      </NativeChatGalleryCoveredFocusContext>
      <button type="button" id="covering-view">
        covering view
      </button>
    </NativeChatMarkdownImageOwnerContext>
  )
}

const dialog = () => screen.getByRole('dialog')
const shown = () => dialog().querySelector('img')?.getAttribute('alt')
const open = (name: string) => {
  // Remote images stay gated until the user explicitly loads them.
  for (const button of screen.queryAllByRole('button', { name: 'Load image' })) {
    fireEvent.click(button)
  }
  fireEvent.click(screen.getByRole('button', { name: `View image: ${name}` }))
}
const right = () => fireEvent.keyDown(dialog(), { key: 'ArrowRight' })
const left = () => fireEvent.keyDown(dialog(), { key: 'ArrowLeft' })
const loadingChip = () => screen.queryByText('Loading image…')

it("steps on past a message's last image into the next message", () => {
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png'), image('b.png')] },
        { id: 'second', images: [image('c.png')] }
      ]}
    />
  )
  open('a.png')
  right()
  expect(shown()).toBe('b.png')
  right()
  expect(shown()).toBe('c.png')
})

it('leaves out pending rows, skips unloaded messages and closes when the shown one goes', () => {
  const messages: Message[] = [
    { id: 'first', images: [image('a.png')] },
    { id: null, images: [image('pending.png')] },
    { id: 'second', images: [image('b.png')] },
    { id: 'third', images: [image('c.png')] }
  ]
  const { rerender } = render(<Chat messages={messages} />)
  open('a.png')
  right()
  expect(shown()).toBe('b.png')

  rerender(<Chat messages={messages} loaded={['first', 'second']} />)
  expect(screen.getByRole('button', { name: 'Next image' }).hasAttribute('disabled')).toBe(true)
  rerender(<Chat messages={messages} loaded={['first']} />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps focus on an arrow when stepping to the end', () => {
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [image('b.png')] }
      ]}
    />
  )
  open('a.png')
  const next = screen.getByRole('button', { name: 'Next image' })
  next.focus()
  fireEvent.click(next)
  expect(shown()).toBe('b.png')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Previous image')
})

it('shows a repeated image afresh and keeps one live region across steps', () => {
  const same = 'https://example.invalid/same.png'
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('one.png', same)] },
        { id: 'second', images: [image('two.png', same)] }
      ]}
    />
  )
  open('one.png')
  const before = dialog().querySelector('img')
  const regions = () => dialog().querySelectorAll('[aria-live]')
  expect(regions()).toHaveLength(1)
  const live = regions()[0]
  act(() => right())
  expect(shown()).toBe('two.png')
  expect(dialog().querySelector('img')).not.toBe(before)
  expect(regions()).toHaveLength(1)
  expect(regions()[0]).toBe(live)
  expect(live.textContent).toBe('Image 2 of 2 in this view: two.png. Last image.')
})

it('shows an image that will not decode as unavailable and offers no copy of it', () => {
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [image('broken.png')] }
      ]}
    />
  )
  open('a.png')
  right()
  const broken = dialog().querySelector('img')
  if (!broken) {
    throw new Error('expected the broken image to be shown')
  }
  expect(broken.getAttribute('alt')).toBe('broken.png')
  fireEvent.error(broken)
  expect(dialog().querySelector('img')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe("Couldn't load broken.png")
  expect(dialog().hasAttribute('data-native-chat-copy-image-src')).toBe(false)
})

it('hands focus to a view that covers the list while the viewer has it', async () => {
  const messages: Message[] = [
    { id: 'first', images: [image('a.png')] },
    { id: 'second', images: [image('b.png')] }
  ]
  const { rerender } = render(<Chat messages={messages} />)
  open('a.png')
  dialog().focus()
  rerender(<Chat messages={messages} covered />)
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement?.id).toBe('covering-view')
})

const PNG = {
  content:
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  isBinary: true,
  mimeType: 'image/png'
}

function delayReread() {
  const reread = Promise.withResolvers<typeof PNG>()
  vi.mocked(readLocalImagePreview).mockResolvedValueOnce(PNG).mockReturnValueOnce(reread.promise)
  return reread
}

function expireOriginals(): void {
  act(() => {
    invalidateLocalImageCache()
    revokeAllPendingBlobUrls()
  })
}

function loadImage(image: HTMLImageElement): void {
  Object.defineProperties(image, {
    complete: { value: true },
    currentSrc: { value: image.src },
    naturalWidth: { value: 1 },
    naturalHeight: { value: 1 }
  })
  fireEvent.load(image)
}

it('reuses the decoded gallery URL past expiry until stepping to another entry', async () => {
  const reread = delayReread()
  const { rerender } = render(
    <Chat
      messages={[
        { id: 'first', images: [{ type: 'image-ref', path: '/w/shot.png' }] },
        { id: 'second', images: [image('other.png')] }
      ]}
    />
  )
  await screen.findByRole('button', { name: 'View image: shot.png' })
  open('shot.png')
  const frame = dialog().querySelector('img')!
  const url = frame.src
  loadImage(frame)
  // The captured images outlive their virtualized rows.
  rerender(<Chat messages={[]} loaded={['first', 'second']} />)
  expireOriginals()
  expect(dialog().querySelector('img')).toBe(frame)
  expect(dialog().hasAttribute('data-native-chat-copy-image-src')).toBe(false)
  await act(async () => reread.resolve(PNG))
  expect([...blobUrlCache.values()]).toEqual([url])
  expect(dialog().getAttribute('data-native-chat-copy-image-src')).toBe(url)

  right()
  expireOriginals()
  expect(resolveObjectURL(url)).toBeUndefined()
})

it('retains a generated thumbnail alone until a slow reread fails', async () => {
  const reread = delayReread()
  const thumbnail = URL.createObjectURL(new Blob(['thumbnail']))
  // Exceed the cache budget so releasing the last handle immediately revokes the URL.
  vi.spyOn(thumbnailQueue, 'generateThumbnailWithSlot').mockResolvedValueOnce({
    url: thumbnail,
    byteSize: 17 * 1024 * 1024,
    blocked: false
  })
  render(
    <NativeChatImageAttachments
      blocks={[{ type: 'image-ref', path: '/w/shot.png' }]}
      runtimeContext={LOCAL}
    />
  )
  const tile = await screen.findByRole('button', { name: 'View image: shot.png' })
  const preview = tile.querySelector('img')!
  loadImage(preview)
  const [original] = blobUrlCache.values()
  expect(tile.getAttribute('data-native-chat-copy-image-src')).toBe(original)
  expireOriginals()
  expect(resolveObjectURL(original)).toBeUndefined()
  expect(screen.getByRole('img')).toBe(preview)
  expect(preview.src).toBe(thumbnail)
  expect(tile.hasAttribute('data-native-chat-copy-image-src')).toBe(false)
  expect(resolveObjectURL(thumbnail)).toBeDefined()
  await act(async () => reread.reject(new Error('missing file')))
  expect(resolveObjectURL(thumbnail)).toBeUndefined()
})

it('keeps a decoded Markdown preview through refocus but only exports current bytes', async () => {
  const reread = delayReread()
  const markdown = (isVisible: boolean) => (
    <NativeChatMarkdownImageOwnerContext
      value={{
        ...OWNER,
        isVisible,
        runtimeContext: LOCAL,
        fileLinkContext: { worktreeId: 'w', worktreePath: '/w', runtimeEnvironmentId: null }
      }}
    >
      <NativeChatMarkdownImage src="/w/shot.png" alt="shot" />
    </NativeChatMarkdownImageOwnerContext>
  )
  const { rerender } = render(markdown(true))
  const preview = await screen.findByRole('img')
  const url = preview.getAttribute('src')!
  const trigger = screen.getByRole('button', { name: 'View image: shot' })
  expect(trigger.hasAttribute('data-native-chat-copy-image-src')).toBe(false)
  fireEvent.load(preview)
  fireEvent.click(trigger)
  const expanded = dialog().querySelector('img')!
  loadImage(expanded)
  const expectCopy = (src: string | null) => {
    expect(trigger.getAttribute('data-native-chat-copy-image-src')).toBe(src)
    expect(dialog().getAttribute('data-native-chat-copy-image-src')).toBe(src)
    expect(screen.getByRole('button', { name: 'Copy as PNG' }).hasAttribute('disabled')).toBe(!src)
  }
  expectCopy(url)
  expireOriginals()
  expect(trigger.querySelector('img')).toBe(preview)
  expectCopy(null)
  await act(async () => reread.resolve(PNG))
  expect([...blobUrlCache.values()]).toEqual([url])
  expect(dialog().querySelector('img')).toBe(expanded)
  expectCopy(url)

  rerender(markdown(false))
  expireOriginals()
  expect(resolveObjectURL(url)).toBeUndefined()
})

it('tries an image again once a reread brings a new payload after one would not decode', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue(PNG)
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [{ type: 'image-ref', path: '/w/shot.png' }] }
      ]}
    />
  )
  await act(async () => {})
  open('a.png')
  right()
  const first = dialog().querySelector('img')
  if (!first) {
    throw new Error('expected the local image to be shown')
  }
  fireEvent.error(first)
  expect(screen.getByRole('status')).toBeTruthy()
  expect(dialog().hasAttribute('data-native-chat-copy-image-src')).toBe(false)

  await act(async () => invalidateLocalImageCache())
  await act(async () => {})
  const reread = dialog().querySelector('img')
  if (!reread) {
    throw new Error('expected the reread image to be shown')
  }
  expect(reread.getAttribute('src')).not.toBe(first.getAttribute('src'))
  // An in-memory image shows within a frame: no Loading chip flashes over it.
  expect(loadingChip()).toBeNull()
  expect(dialog().hasAttribute('data-native-chat-copy-image-src')).toBe(false)
  fireEvent.load(reread)
  expect(dialog().getAttribute('data-native-chat-copy-image-src')).toBe(reread.getAttribute('src'))
})

it('offers Copy only once the shown image has loaded, and again after each step', () => {
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [image('b.png')] }
      ]}
    />
  )
  open('a.png')
  const copySrc = () => dialog().getAttribute('data-native-chat-copy-image-src')
  const shownImage = () => {
    const img = dialog().querySelector('img')
    if (!img) {
      throw new Error('expected an image to be shown')
    }
    return img
  }
  expect(copySrc()).toBeNull()
  fireEvent.load(shownImage())
  expect(copySrc()).toBe('https://example.invalid/a.png')

  right()
  expect(shown()).toBe('b.png')
  expect(copySrc()).toBeNull()
  fireEvent.load(shownImage())
  expect(copySrc()).toBe('https://example.invalid/b.png')
})

it('offers no Copy for an image stepped back to until its new view loads', () => {
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [image('b.png')] }
      ]}
    />
  )
  open('a.png')
  const copySrc = () => dialog().getAttribute('data-native-chat-copy-image-src')
  const shownImage = () => {
    const img = dialog().querySelector('img')
    if (!img) {
      throw new Error('expected an image to be shown')
    }
    return img
  }
  fireEvent.load(shownImage())
  expect(copySrc()).toBe('https://example.invalid/a.png')

  // Back before b.png loads: a.png is drawn afresh and is loading again.
  right()
  expect(shown()).toBe('b.png')
  left()
  expect(shown()).toBe('a.png')
  expect(copySrc()).toBeNull()
  fireEvent.load(shownImage())
  expect(copySrc()).toBe('https://example.invalid/a.png')
})

it('shows Loading over a downloading image until it loads or fails', () => {
  render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [image('b.png')] }
      ]}
    />
  )
  open('a.png')
  const downloading = dialog().querySelector('img')
  if (!downloading) {
    throw new Error('expected the image to stay mounted while it downloads')
  }
  expect(loadingChip()).toBeTruthy()
  fireEvent.load(downloading)
  expect(loadingChip()).toBeNull()

  right()
  const next = dialog().querySelector('img')
  if (!next) {
    throw new Error('expected the next image to stay mounted while it downloads')
  }
  expect(next.getAttribute('alt')).toBe('b.png')
  expect(loadingChip()).toBeTruthy()
  fireEvent.error(next)
  expect(loadingChip()).toBeNull()
  expect(screen.getByRole('status').textContent).toBe("Couldn't load b.png")
})

function MarkdownChat({ messages }: { messages: { id: string; src: string; alt?: string }[] }) {
  return (
    <NativeChatMarkdownImageOwnerContext value={OWNER}>
      <NativeChatImageGallery loadedMessageIds={new Set(messages.map(({ id }) => id))}>
        <div data-native-chat-gallery-root="">
          {messages.map((message) => (
            <NativeChatGalleryMessageContext key={message.id} value={message.id}>
              <NativeChatMarkdownImage src={message.src} alt={message.alt} />
            </NativeChatGalleryMessageContext>
          ))}
        </div>
      </NativeChatImageGallery>
    </NativeChatMarkdownImageOwnerContext>
  )
}

it('names a Markdown image that fails in the viewer', () => {
  render(
    <MarkdownChat
      messages={[
        { id: 'first', src: 'https://example.invalid/a.png', alt: 'a.png' },
        { id: 'second', src: 'https://example.invalid/diagram.png', alt: 'diagram.png' }
      ]}
    />
  )
  // Remote Markdown images stay gated until explicitly loaded by the user.
  for (const button of screen.getAllByRole('button', { name: 'Load image' })) {
    fireEvent.click(button)
  }
  open('a.png')
  right()
  const broken = dialog().querySelector('img')
  if (!broken) {
    throw new Error('expected the Markdown image to be shown')
  }
  fireEvent.error(broken)
  expect(screen.getByRole('status').textContent).toBe("Couldn't load diagram.png")
})

it('leaves GitHub attachment images out of the image set', () => {
  render(
    <MarkdownChat
      messages={[
        { id: 'first', src: 'https://example.invalid/a.png', alt: 'a.png' },
        {
          id: 'second',
          src: 'https://github.com/user-attachments/assets/00000000-0000-0000-0000-000000000000',
          alt: 'attachment.png'
        }
      ]}
    />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
  expect(document.querySelectorAll('[data-native-chat-gallery-item]')).toHaveLength(1)
  open('a.png')
  // A lone image shows no arrows: the attachment is not a step away.
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Next image' })).toBeNull()
})

const expectDisabledDownload = () => {
  expect(screen.queryByRole('link', { name: 'Download' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Download' }).hasAttribute('disabled')).toBe(true)
}

const expectDownloadLink = (href: string, filename: string) => {
  expect(screen.queryByRole('button', { name: 'Download' })).toBeNull()
  const link = screen.getByRole('link', { name: 'Download' })
  expect(link.getAttribute('href')).toBe(href)
  expect(link.getAttribute('download')).toBe(filename)
  expect(link.getAttribute('rel')).toBe(/^https?:/i.test(href) ? 'noopener noreferrer' : null)
}

it('exposes Download in the gallery once loaded, across steps, and disables it on error', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue(PNG)
  render(
    <Chat
      messages={[
        { id: 'first', images: [{ type: 'image-ref', path: '/w/shot.png' }] },
        { id: 'second', images: [image('other.png')] },
        { id: 'third', images: [image('broken.png')] }
      ]}
    />
  )
  await screen.findByRole('button', { name: 'View image: shot.png' })
  open('shot.png')
  expectDisabledDownload()
  const firstFrame = dialog().querySelector('img')!
  const firstUrl = firstFrame.src
  loadImage(firstFrame)
  expectDownloadLink(firstUrl, 'shot.png')

  right()
  expect(shown()).toBe('other.png')
  expectDisabledDownload()
  loadImage(dialog().querySelector('img')!)
  expectDownloadLink('https://example.invalid/other.png', 'other.png')

  left()
  expect(shown()).toBe('shot.png')
  expectDisabledDownload()
  loadImage(dialog().querySelector('img')!)
  expectDownloadLink(firstUrl, 'shot.png')

  right()
  right()
  expect(shown()).toBe('broken.png')
  fireEvent.error(dialog().querySelector('img')!)
  expectDisabledDownload()
})

it('disables gallery Download while an expired local blob rereads and restores it on resolve', async () => {
  const reread = delayReread()
  const { rerender } = render(
    <Chat
      messages={[
        { id: 'first', images: [{ type: 'image-ref', path: '/w/shot.png' }] },
        { id: 'second', images: [image('other.png')] }
      ]}
    />
  )
  await screen.findByRole('button', { name: 'View image: shot.png' })
  open('shot.png')
  const frame = dialog().querySelector('img')!
  const url = frame.src
  loadImage(frame)
  expectDownloadLink(url, 'shot.png')

  rerender(<Chat messages={[]} loaded={['first', 'second']} />)
  expireOriginals()
  expectDisabledDownload()

  await act(async () => reread.resolve(PNG))
  expectDownloadLink(url, 'shot.png')
})

it('exposes Download in the standalone Markdown lightbox and tracks local blob rereads', async () => {
  const reread = delayReread()
  render(
    <NativeChatMarkdownImageOwnerContext
      value={{
        ...OWNER,
        runtimeContext: LOCAL,
        fileLinkContext: { worktreeId: 'w', worktreePath: '/w', runtimeEnvironmentId: null }
      }}
    >
      <NativeChatMarkdownImage src="/w/shot.png" alt="shot" />
    </NativeChatMarkdownImageOwnerContext>
  )
  const preview = await screen.findByRole('img')
  const url = preview.getAttribute('src')!
  fireEvent.load(preview)
  fireEvent.click(screen.getByRole('button', { name: 'View image: shot' }))
  expectDisabledDownload()
  loadImage(dialog().querySelector('img')!)
  expectDownloadLink(url, 'shot.png')

  expireOriginals()
  expectDisabledDownload()

  await act(async () => reread.resolve(PNG))
  expectDownloadLink(url, 'shot.png')
})

it('uses the local basename for Download when a Markdown image has non-filename alt text', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue(PNG)
  const localOwner = {
    ...OWNER,
    runtimeContext: LOCAL,
    fileLinkContext: { worktreeId: 'w', worktreePath: '/w', runtimeEnvironmentId: null }
  }
  render(
    <NativeChatMarkdownImageOwnerContext value={localOwner}>
      <NativeChatImageGallery loadedMessageIds={new Set(['first', 'second'])}>
        <div data-native-chat-gallery-root="">
          <NativeChatGalleryMessageContext value="first">
            <NativeChatMarkdownImage src="/w/diagram.png" alt="Diagram preview" />
          </NativeChatGalleryMessageContext>
          <NativeChatGalleryMessageContext value="second">
            <NativeChatMarkdownImage src="https://example.invalid/other.png" alt="other.png" />
          </NativeChatGalleryMessageContext>
        </div>
      </NativeChatImageGallery>
    </NativeChatMarkdownImageOwnerContext>
  )
  const preview = await screen.findByRole('img')
  const url = preview.getAttribute('src')!
  fireEvent.load(preview)
  open('Diagram preview')
  loadImage(dialog().querySelector('img')!)
  expectDownloadLink(url, 'diagram.png')
})
