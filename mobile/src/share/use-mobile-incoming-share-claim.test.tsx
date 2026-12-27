import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  PickedMobileFile,
  PickedMobileImage
} from '../platform/media-picking/media-picker-contract'

// The share's cache copies, read through expo-file-system's File like any picked file.
const cacheFiles = vi.hoisted(() => new Map<string, Uint8Array>())
vi.mock('react-native', () => ({ Platform: { OS: 'android' } }))
vi.mock('expo-image-picker', () => ({}))
vi.mock('expo-document-picker', () => ({}))
vi.mock('expo-file-system', () => ({
  FileMode: { ReadOnly: 'r' },
  File: class {
    private readonly bytes: Uint8Array
    constructor(uri: string) {
      this.bytes = cacheFiles.get(uri) ?? new Uint8Array()
    }
    get size(): number {
      return this.bytes.byteLength
    }
    open() {
      let read = false
      return {
        size: this.bytes.byteLength,
        readBytes: async () => {
          const chunk = read ? new Uint8Array() : this.bytes
          read = true
          return chunk
        },
        close: () => {}
      }
    }
  }
}))

const { offerIncomingShare, takeIncomingShare } = await import('./incoming-share')
const { useMobileIncomingShareClaim } = await import('./use-mobile-incoming-share-claim')

const photo = {
  uri: 'file:///cache/PXL_0042.jpg',
  mimeType: 'image/jpeg',
  name: 'PXL_0042.jpg',
  size: 3
}
const paper = {
  uri: 'file:///cache/paper.pdf',
  mimeType: 'application/pdf',
  name: 'paper.pdf',
  size: 4
}

type Session = {
  chat?: string
  composerVisible?: boolean
  canAttach?: boolean
  acceptsImages?: boolean
}

async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of items) {
    out.push(item)
  }
  return out
}

describe('useMobileIncomingShareClaim', () => {
  let renderer: ReactTestRenderer | null = null
  let drafts: Record<string, string> = {}
  const openChats = new Set(['a', 'b'])
  let saving: Promise<void> = Promise.resolve()
  const attachedImages: Promise<PickedMobileImage[]>[] = []
  const savedFiles: PickedMobileFile[] = []
  const toasts: string[] = []

  afterEach(() => {
    act(() => renderer?.unmount())
    renderer = null
    drafts = {}
    openChats.clear()
    openChats.add('a').add('b')
    saving = Promise.resolve()
    takeIncomingShare()
    cacheFiles.clear()
    attachedImages.length = 0
    savedFiles.length = 0
    toasts.length = 0
  })

  function ChatSession({
    chat = 'a',
    composerVisible = true,
    canAttach = true,
    acceptsImages = true
  }: Session) {
    useMobileIncomingShareClaim({
      composerVisible,
      canAttach,
      acceptsImages,
      openDraft: () => ({
        isOpen: () => openChats.has(chat),
        append: (text) => {
          if (!openChats.has(chat)) {
            return false
          }
          drafts[chat] = drafts[chat] ? `${drafts[chat]}\n${text}` : text
          return true
        }
      }),
      attachImages: async (picked) => {
        attachedImages.push(collect(picked))
      },
      saveDocument: async (file) => {
        savedFiles.push(file)
        await saving
        return `docs/${file.name}`
      },
      fileReference: (path) => `@${path}`,
      showToast: (message) => toasts.push(message)
    })
    return null
  }

  // Render, then let the claim's take settle.
  async function render(session: Session = {}) {
    await act(async () => {
      if (renderer) {
        renderer.update(createElement(ChatSession, session))
      } else {
        renderer = create(createElement(ChatSession, session))
      }
    })
  }

  function leave() {
    act(() => renderer?.unmount())
    renderer = null
  }

  it('adds a shared URL below the existing draft exactly once across remounts', async () => {
    await render()
    drafts.a = 'Check this'
    leave()
    offerIncomingShare({ text: 'https://example.com', files: [] })
    await render()
    expect(drafts.a).toBe('Check this\nhttps://example.com')

    leave()
    await render()
    await render()
    expect(drafts.a).toBe('Check this\nhttps://example.com')
  })

  it('leaves a share that arrives in an open chat for the destination picker', async () => {
    await render()
    await act(async () => offerIncomingShare({ text: 'https://example.com', files: [] }))
    expect(drafts).toEqual({})

    // Home opens; the chat the user then picks takes it.
    leave()
    await render()
    expect(drafts.a).toBe('https://example.com')
  })

  it('waits until the chat is on screen and can upload, then takes text and photo together', async () => {
    cacheFiles.set(photo.uri, new Uint8Array([1, 2, 3]))
    offerIncomingShare({ text: 'look', files: [photo] })
    await render({ composerVisible: false })
    await render({ canAttach: false })
    expect(drafts).toEqual({})
    expect(attachedImages).toHaveLength(0)

    await render()
    expect(drafts.a).toBe('look')
    expect(await Promise.all(attachedImages)).toEqual([[{ base64: 'AQID', uri: photo.uri }]])
  })

  it('saves a shared document into the workspace and mentions it below the text', async () => {
    cacheFiles.set(paper.uri, new Uint8Array([37, 80, 68, 70]))
    offerIncomingShare({ text: 'cite?', files: [paper] })
    await render()

    expect(savedFiles).toEqual([
      { name: 'paper.pdf', mime: 'application/pdf', byteLength: 4, base64: 'JVBERg==' }
    ])
    expect(drafts.a).toBe('cite?\n@docs/paper.pdf')
  })

  it('delivers to the chat that claimed the share, and to none once that chat is closed', async () => {
    cacheFiles.set(paper.uri, new Uint8Array([37, 80, 68, 70]))
    for (const closes of [false, true]) {
      let finish = () => {}
      saving = new Promise((resolve) => {
        finish = resolve
      })
      offerIncomingShare({ text: '', files: [paper] })
      // Synchronous, so the user is on chat b before a's take resolves.
      act(() => {
        renderer = create(createElement(ChatSession, { chat: 'a' }))
      })
      act(() => renderer?.update(createElement(ChatSession, { chat: 'b' })))
      await render({ chat: 'b' })
      if (closes) {
        openChats.delete('a')
      }
      await act(async () => finish())
      expect(drafts).toEqual({ a: '@docs/paper.pdf' })
      expect(toasts).toHaveLength(closes ? 1 : 0)
      leave()
    }
  })

  it('says so when the session cannot take a shared photo, keeping the rest', async () => {
    cacheFiles.set(photo.uri, new Uint8Array([1, 2, 3]))
    offerIncomingShare({ text: 'look', files: [photo] })
    await render({ acceptsImages: false })

    expect(drafts.a).toBe('look')
    expect(attachedImages).toHaveLength(0)
    expect(toasts).toHaveLength(1)
  })
})
