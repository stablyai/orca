// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readLocalImagePreview } from '@/components/editor/document-images/local-image-src-reader'
import {
  invalidateLocalImageCache,
  resetLocalImageCacheState
} from '@/components/editor/document-images/local-image-src-cache'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatLinkClickContext } from '../actions/native-chat-link-click-context'
import {
  NativeChatMarkdownImageOwnerContext,
  type NativeChatMarkdownImageOwner
} from '../../media/images/native-chat-markdown-image-owner'

vi.mock('@/components/editor/document-images/local-image-src-reader', () => ({
  readLocalImagePreview: vi.fn()
}))
vi.mock('@/diagnostics/crash-reporting/crash-breadcrumb-recorder', () => ({
  recordRendererCrashBreadcrumb: vi.fn()
}))

const OWNER: NativeChatMarkdownImageOwner = {
  fileLinkContext: { worktreeId: 'wt', worktreePath: '/repo', runtimeEnvironmentId: null },
  runtimeContext: { target: { kind: 'local' }, worktreeId: 'wt', worktreePath: '/repo' },
  isVisible: true,
  sessionId: 'session'
}
const PIXELS = '800 × 600'
/** Whether the browser can draw the bytes it was handed. */
let drawable = true

beforeEach(() => {
  drawable = true
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 800
      naturalHeight = 600
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_: string) {
        queueMicrotask(() => (drawable ? this.onload?.() : this.onerror?.()))
      }
    }
  )
  vi.mocked(readLocalImagePreview).mockResolvedValue({
    content: 'AAAA',
    isBinary: true,
    mimeType: 'image/png'
  })
})

afterEach(() => {
  cleanup()
  resetLocalImageCacheState()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function renderLink(content: string, renderImages?: boolean): HTMLElement {
  render(
    <NativeChatLinkClickContext value={() => {}}>
      <NativeChatMarkdownImageOwnerContext value={OWNER}>
        <NativeChatMarkdown content={content} variant="document" renderImages={renderImages} />
      </NativeChatMarkdownImageOwnerContext>
    </NativeChatLinkClickContext>
  )
  return screen.getByText('shot')
}

async function settle(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400)
  })
}

async function hover(link: HTMLElement): Promise<void> {
  fireEvent.pointerEnter(link, { pointerType: 'mouse', buttons: 0 })
  await settle()
}

it('drops the card when its file can no longer be read, and opens it again on a new hover', async () => {
  const link = renderLink('| Image |\n| --- |\n| [shot](/repo/shot.png) |')
  await hover(link)
  expect(screen.queryByText(PIXELS, { exact: false })).not.toBeNull()

  vi.mocked(readLocalImagePreview).mockRejectedValueOnce(new Error('deleted'))
  act(() => invalidateLocalImageCache())
  await settle()
  expect(screen.queryByText(PIXELS, { exact: false })).toBeNull()

  // The file is back: nothing opens until the link is hovered again.
  act(() => invalidateLocalImageCache())
  await settle()
  expect(screen.queryByText(PIXELS, { exact: false })).toBeNull()
  await hover(link)
  expect(screen.queryByText(PIXELS, { exact: false })).not.toBeNull()
})

it('drops the card when its file is reread but can no longer be drawn', async () => {
  const link = renderLink('| Image |\n| --- |\n| [shot](/repo/shot.png) |')
  await hover(link)
  expect(screen.queryByText(PIXELS, { exact: false })).not.toBeNull()

  drawable = false
  act(() => invalidateLocalImageCache())
  await settle()
  expect(readLocalImagePreview).toHaveBeenCalledTimes(2)
  expect(screen.queryByText(PIXELS, { exact: false })).toBeNull()
})

it('previews a paragraph link only where the message does not draw its image', async () => {
  await hover(renderLink('See [shot](/repo/shot.png)', false))
  expect(screen.queryByText(PIXELS, { exact: false })).not.toBeNull()
  cleanup()

  await hover(renderLink('See [shot](/repo/shot.png)'))
  expect(screen.queryByText(PIXELS, { exact: false })).toBeNull()
})
