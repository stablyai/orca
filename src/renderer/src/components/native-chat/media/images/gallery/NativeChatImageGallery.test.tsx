// @vitest-environment happy-dom

import { resolveObjectURL } from 'node:buffer'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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
const shown = () => dialog().querySelector('h2')?.textContent
/** The viewer reads each image's size off screen before it draws it. */
const loader = () => {
  const img = dialog().querySelector<HTMLImageElement>('img.hidden')
  if (!img) {
    throw new Error('expected an image to be loading')
  }
  return img
}
const picture = () => dialog().querySelector<HTMLImageElement>('img:not(.hidden)')
const copySrc = () => dialog().getAttribute('data-native-chat-copy-image-src')
const liveRegions = () => dialog().querySelectorAll('p[aria-live]')
const open = (name: string) => {
  // Remote images stay gated until the user explicitly loads them.
  for (const button of screen.queryAllByRole('button', { name: 'Load image' })) {
    fireEvent.click(button)
  }
  fireEvent.click(screen.getByRole('button', { name: `View image: ${name}` }))
}
const right = () => fireEvent.keyDown(dialog(), { key: 'ArrowRight' })
const left = () => fireEvent.keyDown(dialog(), { key: 'ArrowLeft' })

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
  expect(screen.getByRole('button', { name: 'Next image' }).getAttribute('aria-disabled')).toBe(
    'true'
  )
  rerender(<Chat messages={messages} loaded={['first']} />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps focus in the viewer when stepping to the end', () => {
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
  expect(document.activeElement?.hasAttribute('data-native-chat-media-viewport')).toBe(true)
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
  const before = loader()
  expect(liveRegions()).toHaveLength(1)
  const live = liveRegions()[0]
  act(() => right())
  expect(shown()).toBe('two.png')
  expect(loader()).not.toBe(before)
  expect(liveRegions()).toHaveLength(1)
  expect(liveRegions()[0]).toBe(live)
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
  expect(shown()).toBe('broken.png')
  fireEvent.error(loader())
  expect(dialog().querySelector('img')).toBeNull()
  expect(dialog().textContent).toContain('broken.png')
  expect(copySrc()).toBeNull()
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
  const url = loader().src
  loadImage(loader())
  expect(copySrc()).toBe(url)
  // The captured images outlive their virtualized rows.
  rerender(<Chat messages={[]} loaded={['first', 'second']} />)
  act(() => invalidateLocalImageCache())
  expect(copySrc()).toBeNull()
  expect(dialog().querySelector('a[download]')?.hasAttribute('href')).toBe(false)
  expect(annotate().getAttribute('aria-disabled')).toBe('true')
  act(() => revokeAllPendingBlobUrls())
  // The shown image stays readable while its file is read again.
  expect(resolveObjectURL(url)).toBeDefined()
  expect(copySrc()).toBeNull()
  expect(screen.getByRole('button', { name: 'Copy image' }).getAttribute('aria-disabled')).toBe(
    'true'
  )
  await act(async () => reread.resolve(PNG))
  expect([...blobUrlCache.values()]).toEqual([url])
  expect(copySrc()).toBe(url)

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
  loadImage(loader())
  const expanded = picture()
  const expectCopy = (src: string | null) => {
    expect(trigger.getAttribute('data-native-chat-copy-image-src')).toBe(src)
    expect(copySrc()).toBe(src)
  }
  expectCopy(url)
  expireOriginals()
  expect(trigger.querySelector('img')).toBe(preview)
  expectCopy(null)
  expect(dialog().querySelector('a[download]')?.hasAttribute('href')).toBe(false)
  await act(async () => reread.resolve(PNG))
  expect([...blobUrlCache.values()]).toEqual([url])
  expect(picture()).toBe(expanded)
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
  const first = loader()
  fireEvent.error(first)
  expect(dialog().querySelector('img')).toBeNull()
  expect(copySrc()).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  // The new payload is checked before it is drawn.
  const reread = await waitFor(loader)
  expect(reread.getAttribute('src')).not.toBe(first.getAttribute('src'))
  // An in-memory image shows within a frame: no Loading chip flashes over it.
  expect(screen.queryByText('Loading image…')).toBeNull()
  expect(copySrc()).toBeNull()
  loadImage(reread)
  expect(copySrc()).toBe(reread.getAttribute('src'))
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
  expect(copySrc()).toBeNull()
  loadImage(loader())
  expect(copySrc()).toBe('https://example.invalid/a.png')

  right()
  expect(shown()).toBe('b.png')
  expect(copySrc()).toBeNull()
  loadImage(loader())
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
  loadImage(loader())
  expect(copySrc()).toBe('https://example.invalid/a.png')

  // Back before b.png loads: a.png is drawn afresh and is loading again.
  right()
  expect(shown()).toBe('b.png')
  left()
  expect(shown()).toBe('a.png')
  expect(copySrc()).toBeNull()
  loadImage(loader())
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
  const loading = () => screen.queryByText('Loading image…')
  expect(loading()).toBeTruthy()
  loadImage(loader())
  expect(loading()).toBeNull()

  right()
  expect(shown()).toBe('b.png')
  expect(loading()).toBeTruthy()
  fireEvent.error(loader())
  expect(loading()).toBeNull()
  expect(dialog().textContent).toContain('b.png')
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
  fireEvent.error(loader())
  expect(shown()).toBe('diagram.png')
  expect(dialog().querySelector('[role=status]')?.textContent).toContain(
    "Couldn't load diagram.png"
  )
  expect(dialog().querySelector('img')).toBeNull()
  expect(dialog().textContent).toContain('diagram.png')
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

const annotate = () => screen.getByRole('button', { name: /^(Annotate|Done)$/ })

it('annotates a local image in place with C, and Esc unwinds annotating then closes', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue(PNG)
  render(
    <Chat
      messages={[
        { id: 'first', images: [{ type: 'image-ref', path: '/w/shot.png' }] },
        { id: 'second', images: [image('b.png')] }
      ]}
    />
  )
  await screen.findByRole('button', { name: 'View image: shot.png' })
  open('shot.png')
  loadImage(loader())
  fireEvent.keyDown(dialog(), { key: 'c', code: 'KeyC' })
  // The same viewer takes the notes: no second viewer opens for them.
  expect(screen.getAllByRole('dialog')).toHaveLength(1)
  expect(annotate().getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('group', { name: 'Image controls' }).textContent).toContain('1 / 2')
  fireEvent.keyDown(dialog(), { key: 'Escape' })
  expect(annotate().getAttribute('aria-pressed')).toBe('false')
  fireEvent.keyDown(dialog(), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps web images view-only in the image set and in a lone Markdown image', () => {
  const { unmount } = render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [image('b.png')] }
      ]}
    />
  )
  open('a.png')
  loadImage(loader())
  expect(annotate().getAttribute('aria-disabled')).toBe('true')
  fireEvent.keyDown(dialog(), { key: 'c', code: 'KeyC' })
  expect(annotate().getAttribute('aria-pressed')).toBe('false')
  unmount()

  render(
    <MarkdownChat messages={[{ id: 'only', src: 'https://example.invalid/m.png', alt: 'm.png' }]} />
  )
  fireEvent.click(screen.getByRole('button', { name: 'Load image' }))
  open('m.png')
  expect(screen.getByRole('group', { name: 'Image controls' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Next image' })).toBeNull()
  expect(annotate().getAttribute('aria-disabled')).toBe('true')
})

it('keeps the gallery scope attached to the dialog and restores the opening thumbnail', async () => {
  render(
    <Chat
      messages={Array.from({ length: 8 }, (_, at) => ({
        id: String(at),
        images: [0, 1, 2].map((offset) => image(`${at * 3 + offset}.png`))
      }))}
    />
  )
  open('10.png')
  right()
  expect(shown()).toBe('11.png')
  expect(
    document.getElementById(dialog().getAttribute('aria-describedby') ?? '')?.textContent
  ).toContain('12 of 24')
  fireEvent.keyDown(dialog(), { key: 'Escape' })
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('aria-label')).toBe('View image: 10.png')
  )
})

it('indicates a lone Markdown download and announces failure', () => {
  render(
    <MarkdownChat messages={[{ id: 'only', src: 'https://example.invalid/m.png', alt: 'm.png' }]} />
  )
  open('m.png')
  expect(dialog().textContent).toContain('Loading image…')
  fireEvent.error(loader())
  expect(dialog().querySelector('[role=status]')?.textContent).toContain("Couldn't load m.png")
})

it('skips a captured local tile if its replacement fails inspection before opening', async () => {
  vi.mocked(readLocalImagePreview).mockResolvedValue(PNG)
  const { rerender } = render(
    <Chat
      messages={[
        { id: 'first', images: [image('a.png')] },
        { id: 'second', images: [{ type: 'image-ref', path: '/w/shot.png' }] },
        { id: 'third', images: [image('end.png')] }
      ]}
    />
  )
  await screen.findByRole('button', { name: 'View image: shot.png' })
  open('a.png')
  rerender(<Chat messages={[]} loaded={['first', 'second', 'third']} />)
  expireOriginals()
  vi.spyOn(thumbnailQueue, 'generateThumbnailWithSlot').mockResolvedValue({
    url: null,
    byteSize: 0,
    blocked: true
  })
  await act(async () => {
    right()
  })
  expect(shown()).toBe('end.png')
})
