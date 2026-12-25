// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotItemCommentImage, BotItemEvent } from '../../../../../shared/bots/items/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { NativeChatMarkdownImageOwnerContext } from '../../native-chat/media/images/native-chat-markdown-image-owner'
import { BotItemCommentCard } from './comments/BotItemCommentCard'

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

function storePath(uuid: string, filename: string): string {
  return `/fixture/agent-session-attachments/${uuid}/${filename}`
}

const INLINE_A_PATH = storePath('11111111-2222-3333-4444-555555555551', 'option-a.png')
const INLINE_B_PATH = storePath('11111111-2222-3333-4444-555555555552', 'option b.png')
const INLINE_EXTRA_PATH = storePath(
  '11111111-2222-3333-4444-555555555553',
  'diagnostics-fallback.png'
)

const GALLERY_A_PATH = storePath('22222222-2222-3333-4444-555555555551', 'option-a.png')
const GALLERY_B_PATH = storePath('22222222-2222-3333-4444-555555555552', 'option b.png')
const GALLERY_EXTRA_PATH = storePath(
  '22222222-2222-3333-4444-555555555553',
  'diagnostics-fallback.png'
)

const SECURITY_SAFE_PATH = storePath('33333333-2222-3333-4444-555555555551', 'option-a.png')
const DUP_1_PATH = storePath('44444444-2222-3333-4444-555555555551', 'chart.png')
const DUP_2_PATH = storePath('44444444-2222-3333-4444-555555555552', 'chart.png')
const FOLDED_A_PATH = storePath('55555555-2222-3333-4444-555555555551', 'option-a.png')
const FOLDED_EXTRA_PATH = storePath(
  '55555555-2222-3333-4444-555555555552',
  'diagnostics-fallback.png'
)
const CLAMPED_A_PATH = storePath('66666666-2222-3333-4444-555555555551', 'option-a.png')
const CLAMPED_EXTRA_PATH = storePath(
  '66666666-2222-3333-4444-555555555552',
  'diagnostics-fallback.png'
)
const OWNER_A_PATH = storePath('77777777-2222-3333-4444-555555555551', 'option-a.png')

const KNOWN_IMAGES: Record<string, string> = {
  [INLINE_A_PATH]: PNG_BASE64,
  [INLINE_B_PATH]: PNG_BASE64,
  [INLINE_EXTRA_PATH]: PNG_BASE64,
  [GALLERY_A_PATH]: PNG_BASE64,
  [GALLERY_B_PATH]: PNG_BASE64,
  [GALLERY_EXTRA_PATH]: PNG_BASE64,
  [SECURITY_SAFE_PATH]: PNG_BASE64,
  [DUP_1_PATH]: PNG_BASE64,
  [DUP_2_PATH]: PNG_BASE64,
  [FOLDED_A_PATH]: PNG_BASE64,
  [FOLDED_EXTRA_PATH]: PNG_BASE64,
  [CLAMPED_A_PATH]: PNG_BASE64,
  [CLAMPED_EXTRA_PATH]: PNG_BASE64,
  [OWNER_A_PATH]: PNG_BASE64
}

const LOCAL_CONTEXT: RuntimeFileOperationArgs = {
  target: { kind: 'local' },
  worktreeId: null,
  worktreePath: null
}

const IMAGE_OWNER = {
  fileLinkContext: null,
  runtimeContext: LOCAL_CONTEXT,
  isVisible: true,
  sessionId: 'test-bot-item-inline-images'
}

let readPaths: string[] = []
let savedApi: typeof window.api | undefined
let blobRegistry = new Map<string, Blob>()
let originalCreateObjectURL: typeof URL.createObjectURL
let originalRevokeObjectURL: typeof URL.revokeObjectURL
let originalFetch: typeof globalThis.fetch

beforeEach(() => {
  readPaths = []
  savedApi = window.api
  blobRegistry = new Map()
  originalCreateObjectURL = URL.createObjectURL.bind(URL)
  originalRevokeObjectURL = URL.revokeObjectURL.bind(URL)
  originalFetch = globalThis.fetch

  // Exercise observeTranscriptVisibility's immediate-visible fallback deterministically in happy-dom.
  vi.stubGlobal('IntersectionObserver', undefined)
  // happy-dom cannot fetch its own blob: URLs; back them in-memory so real thumbnail inspection runs.
  let nextBlobId = 1
  vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
    const url = `blob:test-inline-image/${nextBlobId++}`
    if (obj instanceof Blob) {
      blobRegistry.set(url, obj)
    }
    return url
  })
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url: string) => {
    blobRegistry.delete(url)
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      const blob = blobRegistry.get(url)
      if (blob) {
        return new Response(blob, {
          status: 200,
          headers: { 'content-type': blob.type || 'image/png' }
        })
      }
      return originalFetch(input, init)
    })
  )

  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: {
      ...savedApi,
      fs: {
        ...savedApi?.fs,
        readFile: vi.fn(async (args: { filePath: string }) => {
          readPaths.push(args.filePath)
          const content = KNOWN_IMAGES[args.filePath]
          if (content) {
            return { content, isBinary: true, mimeType: 'image/png' }
          }
          throw new Error(`Unexpected readFile path: ${args.filePath}`)
        })
      }
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  URL.createObjectURL = originalCreateObjectURL
  URL.revokeObjectURL = originalRevokeObjectURL
  Object.defineProperty(window, 'api', {
    configurable: true,
    writable: true,
    value: savedApi
  })
})

function renderCard({
  event,
  latest = true,
  waiting = false,
  answers
}: {
  event: BotItemEvent
  latest?: boolean
  waiting?: boolean
  answers?: (BotItemEvent | null)[]
}): ReturnType<typeof render> {
  const item = makeTestBotItem(801, {
    status: waiting ? 'needs_you' : 'working',
    question: waiting ? { eventId: event.id, text: 'Which option?' } : null
  })
  return render(
    <TooltipProvider>
      <NativeChatMarkdownImageOwnerContext value={IMAGE_OWNER}>
        <BotItemCommentCard
          bot={fixtureCos}
          item={item}
          entry={{ event, waiting, answers }}
          latest={latest}
        />
      </NativeChatMarkdownImageOwnerContext>
    </TooltipProvider>
  )
}

function makeCommentEvent(
  id: string,
  text: string,
  images: BotItemCommentImage[],
  actor: BotItemEvent['actor'] = { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' }
): BotItemEvent {
  return {
    id,
    kind: 'commented',
    actor,
    data: { text, images },
    at: 1_700_000_000_000
  }
}

describe('BotItemCommentCard inline images', () => {
  it('renders attached images inline in prose and tables, deduplicates bottom strip, and protects code blocks', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: INLINE_A_PATH, name: 'option-a.png', bytes: 100 },
      { path: INLINE_B_PATH, name: 'option b.png', bytes: 120 },
      { path: INLINE_EXTRA_PATH, name: 'diagnostics-fallback.png', bytes: 90 }
    ]
    const markdown = [
      'Lead paragraph before the inline shot.',
      '',
      '![Option A overview](option-a.png)',
      '',
      '| Variant | Preview |',
      '| --- | --- |',
      '| Compact | ![Compact](./option-a.png) |',
      '| Split | ![Split](option%20b.png) |',
      '',
      'Inline code stays literal: `![Inline code](diagnostics-fallback.png)`.',
      '',
      '```markdown',
      '![Fenced example](diagnostics-fallback.png)',
      '```'
    ].join('\n')

    const { container } = renderCard({
      event: makeCommentEvent('c-inline-1', markdown, attachments)
    })

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(3)
    })

    const tableInlineImages = container.querySelectorAll('td [data-bot-item-inline-image] img')
    expect(tableInlineImages).toHaveLength(2)
    expect(tableInlineImages[0]!.getAttribute('alt')).toBe('Compact')
    expect(tableInlineImages[1]!.getAttribute('alt')).toBe('Split')

    const bottomStrip = container.querySelector('[data-bot-item-comment-images]')!
    expect(bottomStrip).not.toBeNull()
    await waitFor(() => {
      expect(bottomStrip.querySelectorAll('img')).toHaveLength(1)
    })
    expect(bottomStrip.querySelector('img')!.getAttribute('alt')).toBe('diagnostics-fallback.png')
    expect(container.querySelector('code')?.textContent).toContain(
      '![Inline code](diagnostics-fallback.png)'
    )
    expect(container.textContent).toContain('![Fenced example](diagnostics-fallback.png)')
  })

  it('opens the shared lightbox from an inline image and steps across inline and bottom images', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: GALLERY_A_PATH, name: 'option-a.png', bytes: 100 },
      { path: GALLERY_B_PATH, name: 'option b.png', bytes: 120 },
      { path: GALLERY_EXTRA_PATH, name: 'diagnostics-fallback.png', bytes: 90 }
    ]
    const markdown = ['First ![Split](option%20b.png)', '', 'Second ![Compact](option-a.png)'].join(
      '\n'
    )

    const { container } = renderCard({
      event: makeCommentEvent('c-gallery-1', markdown, attachments)
    })

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] button')).toHaveLength(2)
      expect(container.querySelectorAll('[data-bot-item-comment-images] button')).toHaveLength(1)
    })

    // Gallery order follows reading order: option b.png -> option-a.png -> diagnostics-fallback.png.
    const firstInlineButton = container.querySelector<HTMLButtonElement>(
      '[data-bot-item-inline-image] button'
    )!
    fireEvent.click(firstInlineButton)

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('option b.png')

    const nextButton = screen.getByRole('button', { name: 'Next image' })
    fireEvent.click(nextButton)
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('option-a.png')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Next image' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('diagnostics-fallback.png')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Previous image' }))
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('option-a.png')
    })
  })

  it('falls back safely without reading arbitrary paths and keeps valid bottom attachments intact', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: SECURITY_SAFE_PATH, name: 'option-a.png', bytes: 100 }
    ]
    const markdown = [
      '![Missing](missing.png)',
      '![Non image](report.pdf)',
      '![Traversal](../secret.png)',
      '![Absolute](/etc/passwd.png)',
      '![File URI](file:///etc/passwd.png)',
      'Authored link stays link: [Inspect](option-a.png)'
    ].join('\n\n')

    const { container } = renderCard({
      event: makeCommentEvent('c-security-1', markdown, attachments)
    })

    const bottomStrip = container.querySelector('[data-bot-item-comment-images]')!
    await waitFor(() => {
      expect(bottomStrip.querySelectorAll('img')).toHaveLength(1)
    })

    expect(container.querySelectorAll('[data-bot-item-inline-image]')).toHaveLength(0)
    const fallbacks = [...container.querySelectorAll('[data-bot-item-inline-image-fallback]')].map(
      (node) => node.textContent
    )
    expect(fallbacks).toEqual(['Missing', 'Non image', 'Traversal', 'Absolute', 'File URI'])
    expect(container.textContent).not.toContain('#orca-native-chat-file')
    expect(readPaths).toEqual([SECURITY_SAFE_PATH])
  })

  it('resolves duplicate attachment basenames deterministically and keeps the second copy in the bottom strip', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: DUP_1_PATH, name: 'chart.png', bytes: 100 },
      { path: DUP_2_PATH, name: 'chart.png', bytes: 120 }
    ]
    const { container } = renderCard({
      event: makeCommentEvent('c-dup-1', 'Primary ![Chart](chart.png)', attachments)
    })

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(1)
      expect(container.querySelectorAll('[data-bot-item-comment-images] img')).toHaveLength(1)
    })

    expect(readPaths).toContain(DUP_1_PATH)
    expect(readPaths).toContain(DUP_2_PATH)
  })

  it('skips image reads while an answered ask is folded and loads inline and bottom images on unfold', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: FOLDED_A_PATH, name: 'option-a.png', bytes: 100 },
      { path: FOLDED_EXTRA_PATH, name: 'diagnostics-fallback.png', bytes: 90 }
    ]
    const askEvent: BotItemEvent = {
      id: 'ask-folded-1',
      kind: 'commented',
      actor: { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' },
      data: {
        text: 'Choose variant',
        ask: {
          context: 'Preview:\n\n![Option A](option-a.png)',
          questions: [{ prompt: 'Which layout?', options: [{ label: 'Option A' }] }]
        },
        images: attachments
      },
      at: 1_700_000_000_000
    }
    const answerEvent: BotItemEvent = {
      id: 'ans-1',
      kind: 'commented',
      actor: { kind: 'owner' },
      data: { text: 'Option A', answers: 'ask-folded-1' },
      at: 1_700_000_001_000
    }

    const { container } = renderCard({
      event: askEvent,
      waiting: false,
      answers: [answerEvent]
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(readPaths).toEqual([])
    expect(container.querySelectorAll('[data-bot-item-inline-image]')).toHaveLength(0)
    expect(container.querySelector('[data-bot-item-comment-images]')).toBeNull()

    const foldButton = container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!
    fireEvent.click(foldButton)

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(1)
      expect(container.querySelectorAll('[data-bot-item-comment-images] img')).toHaveLength(1)
    })
    expect(readPaths).toContain(FOLDED_A_PATH)
    expect(readPaths).toContain(FOLDED_EXTRA_PATH)
  })

  it('defers inline images behind Show more on clamped older comments until expanded', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: CLAMPED_A_PATH, name: 'option-a.png', bytes: 100 },
      { path: CLAMPED_EXTRA_PATH, name: 'diagnostics-fallback.png', bytes: 90 }
    ]
    const { container } = renderCard({
      event: makeCommentEvent(
        'c-clamped-1',
        'Short lead.\n\n![Option A](option-a.png)',
        attachments
      ),
      latest: false
    })

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-comment-images] img')).toHaveLength(1)
    })

    expect(container.querySelectorAll('[data-bot-item-inline-image]')).toHaveLength(0)
    expect(container.querySelectorAll('[data-bot-item-inline-image-collapsed]')).toHaveLength(1)
    expect(readPaths).toEqual([CLAMPED_EXTRA_PATH])

    const showMore = screen.getByRole('button', { name: 'Show more' })
    fireEvent.click(showMore)

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(1)
    })
    expect(readPaths).toContain(CLAMPED_A_PATH)
  })

  it('applies identical inline resolution and security rules to owner comments', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: OWNER_A_PATH, name: 'option-a.png', bytes: 100 }
    ]
    const { container } = renderCard({
      event: makeCommentEvent(
        'c-owner-1',
        'Owner capture:\n\n![Owner shot](option-a.png)\n\n![Blocked](../private.png)',
        attachments,
        { kind: 'owner' }
      )
    })

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(1)
    })
    expect(container.querySelector('[data-bot-item-comment-images]')).toBeNull()
    expect(container.querySelector('[data-bot-item-inline-image-fallback]')?.textContent).toBe(
      'Blocked'
    )
    expect(readPaths).toEqual([OWNER_A_PATH])
  })

  it('offers Show more for a deferred remote image in a short older comment', async () => {
    const { container } = renderCard({
      event: makeCommentEvent(
        'c-remote-1',
        'Short body.\n\n![Remote shot](https://example.com/remote-shot.png)',
        []
      ),
      latest: false
    })

    await waitFor(() => {
      expect(container.querySelector('[data-bot-item-inline-image-collapsed]')).not.toBeNull()
    })
    const showMore = screen.getByRole('button', { name: 'Show more' })
    fireEvent.click(showMore)

    await waitFor(() => {
      expect(container.querySelector('[data-bot-item-inline-image-collapsed]')).toBeNull()
    })
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
  })

  it('keeps the inline tile mounted when the card re-renders', async () => {
    const attachments: BotItemCommentImage[] = [
      { path: INLINE_A_PATH, name: 'option-a.png', bytes: 100 }
    ]
    const event = makeCommentEvent('c-stable-1', '![Option A](option-a.png)', attachments)
    const item = makeTestBotItem(801, { status: 'working', question: null })

    function Harness() {
      const [tick, setTick] = useState(0)
      return (
        <>
          <button
            type="button"
            data-testid="rerender-card"
            onClick={() => setTick((value) => value + 1)}
          >
            rerender {tick}
          </button>
          <TooltipProvider>
            <NativeChatMarkdownImageOwnerContext value={IMAGE_OWNER}>
              <BotItemCommentCard bot={fixtureCos} item={item} entry={{ event }} latest />
            </NativeChatMarkdownImageOwnerContext>
          </TooltipProvider>
        </>
      )
    }

    const { container } = render(<Harness />)

    await waitFor(() => {
      expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(1)
    })
    const inlineImage = container.querySelector('[data-bot-item-inline-image]')!

    fireEvent.click(container.querySelector('[data-testid="rerender-card"]')!)

    // A new Markdown img component type would remount the tile and replace this node.
    expect(container.querySelector('[data-bot-item-inline-image]')).toBe(inlineImage)
    expect(container.querySelectorAll('[data-bot-item-inline-image] img')).toHaveLength(1)
  })
})
