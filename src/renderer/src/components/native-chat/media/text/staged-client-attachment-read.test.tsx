// @vitest-environment happy-dom

import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import {
  attachmentBase64Ranges,
  AttachmentOverSizeLimitError
} from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextChunkSchema } from '../../../../../../shared/attachment-text/attachment-text-source'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { NativeChatImageAttachmentPreview } from '../../attachments/chips/NativeChatImageAttachmentPreview'
import {
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile
} from '../../drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import { NativeChatLinkClickContext } from '../../links/actions/native-chat-link-click-context'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { NativeChatImageViewer } from '../images/NativeChatImageAttachments'
import { NativeChatImageTile } from '../images/NativeChatImageTile'
import { isStagedTranscriptImage } from '../images/transcript-image-source'
import { NativeChatAttachmentPreview } from '../files/NativeChatAttachmentPreview'
import { NativeChatUserMessageRow } from '../../messages/rows/NativeChatUserMessageRow'
import { formatAttachmentPreviewError } from './native-chat-text-attachment-error'
import { createChatAttachmentReader } from './native-chat-text-attachment-read'

const callRuntimeRpc = vi.fn()
const getPairedWebClientEnvironmentId = vi.fn<() => string | null>(() => null)
const isWebClientLocation = vi.fn(() => false)
const saveNativeChatAttachment = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpc(...args)
}))
vi.mock('@/app-shell/platform/paired-web-client-host', () => ({
  getPairedWebClientEnvironmentId: () => getPairedWebClientEnvironmentId()
}))
vi.mock('@/app-shell/platform/web-client-location', () => ({
  isWebClientLocation: () => isWebClientLocation()
}))
vi.mock('../files/native-chat-attachment-save', () => ({
  saveNativeChatAttachment: (...args: unknown[]) => saveNativeChatAttachment(...args)
}))

const REMOTE_TARGET = { kind: 'environment' as const, environmentId: 'env-remote' }
const REMOTE_CONTEXT = {
  target: REMOTE_TARGET,
  worktreeId: 'wt-1',
  worktreePath: '/remote/repo'
}

const SCOPE_A = structuredAgentSessionDraftScopeKey('session-a')
const SCOPE_B = structuredAgentSessionDraftScopeKey('session-b')
const OWNER_A = {
  fileLinkContext: null,
  runtimeContext: REMOTE_CONTEXT,
  isVisible: true,
  sessionId: 'session-a'
}

beforeEach(() => {
  callRuntimeRpc.mockReset()
  getPairedWebClientEnvironmentId.mockReturnValue(null)
  isWebClientLocation.mockReturnValue(false)
  saveNativeChatAttachment.mockReset()
  Reflect.set(window, 'api', {
    fs: {
      stat: vi.fn().mockResolvedValue({ isDirectory: false, size: 11, mtime: 1000, ctime: 900 }),
      readFileChunk: vi.fn().mockResolvedValue({
        contentBase64: btoa('hello world'),
        bytesRead: 11,
        eof: true,
        size: 11,
        mtime: 1000,
        ctime: 900
      })
    },
    shell: { openFilePath: vi.fn().mockResolvedValue(true) },
    gh: { enqueuePRRefresh: vi.fn().mockResolvedValue(undefined) },
    ui: { writeClipboardText: vi.fn().mockResolvedValue(undefined) }
  })
})

afterEach(() => {
  cleanup()
  releaseNativeChatStagedFiles(SCOPE_A)
  releaseNativeChatStagedFiles(SCOPE_B)
})

describe('staged client attachment reader', () => {
  it('reads held browser Files and desktop files locally without touching host RPCs, and rejects expired or oversized reads', async () => {
    const [token] = holdBrowserAttachmentFiles([
      new File(['browser bytes'], 'notes.txt', { type: 'text/plain', lastModified: 2000 })
    ])
    stageNativeChatDraftFile(SCOPE_A, token)

    const browserRead = createChatAttachmentReader(REMOTE_TARGET, undefined, SCOPE_A)
    const browserChunk = attachmentTextChunkSchema.parse(
      await browserRead({ path: token, offset: 0, length: 64 })
    )
    expect(atob(browserChunk.contentBase64)).toBe('browser bytes')
    expect(browserChunk.size).toBe(13)
    expect(browserChunk.eof).toBe(true)
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    const desktopPath = '/Users/demo/notes.txt'
    stageNativeChatDraftFile(SCOPE_A, desktopPath)
    const desktopRead = createChatAttachmentReader(REMOTE_TARGET, undefined, SCOPE_A)
    const first = attachmentTextChunkSchema.parse(
      await desktopRead({ path: desktopPath, offset: 0, length: 64 })
    )
    expect(atob(first.contentBase64)).toBe('hello world')
    expect(window.api.fs.readFileChunk).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: desktopPath, access: { kind: 'user-file' } })
    )
    // Single IPC per chunk: fstat metadata rides on readFileChunk, so fs.stat is not called.
    expect(window.api.fs.stat).not.toHaveBeenCalled()
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    // File mutation invalidates the snapshot instead of mixing bytes.
    vi.mocked(window.api.fs.readFileChunk).mockResolvedValueOnce({
      contentBase64: btoa('hello world!'),
      bytesRead: 12,
      eof: true,
      size: 12,
      mtime: 2000,
      ctime: 900
    })
    await expect(
      desktopRead({ path: desktopPath, offset: 0, length: 64, expectedSnapshot: first.snapshot })
    ).rejects.toThrow('Attachment changed')

    // Electron IPC-wrapped mid-read rewrite error maps to STAGED_CHANGED_ERROR.
    vi.mocked(window.api.fs.readFileChunk).mockRejectedValueOnce(
      new Error("Error invoking remote method 'fs:readFileChunk': Error: File changed during read")
    )
    await expect(
      desktopRead({ path: desktopPath, offset: 0, length: 64, expectedSnapshot: first.snapshot })
    ).rejects.toThrow('Attachment changed')

    // Over-budget files throw AttachmentOverSizeLimitError.
    vi.mocked(window.api.fs.readFileChunk).mockResolvedValueOnce({
      contentBase64: '',
      bytesRead: 0,
      eof: false,
      size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
      mtime: 1000,
      ctime: 900
    })
    await expect(desktopRead({ path: desktopPath, offset: 0, length: 1 })).rejects.toBeInstanceOf(
      AttachmentOverSizeLimitError
    )

    // Paired web rejects non-token local paths instead of routing them to window.api.fs (remote RPC).
    getPairedWebClientEnvironmentId.mockReturnValue('env-remote')
    await expect(desktopRead({ path: desktopPath, offset: 0, length: 64 })).rejects.toThrow(
      'no longer pending'
    )
    getPairedWebClientEnvironmentId.mockReturnValue(null)

    // Releasing the staged scope expires the reader and never falls back to the server.
    releaseNativeChatStagedFiles(SCOPE_A)
    await expect(desktopRead({ path: desktopPath, offset: 0, length: 64 })).rejects.toThrow(
      'no longer pending'
    )
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })

  it('never falls back to host RPCs when a mounted staged image tile is released', () => {
    const imgPath = '/Users/demo/pending-shot.png'
    stageNativeChatDraftFile(SCOPE_A, imgPath)
    const { rerender } = render(
      <TooltipProvider>
        <NativeChatImageTile
          block={{ type: 'image-ref', path: imgPath }}
          onOpen={() => {}}
          runtimeContext={REMOTE_CONTEXT}
          stagedScope={SCOPE_A}
        />
      </TooltipProvider>
    )
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    act(() => {
      releaseNativeChatStagedFiles(SCOPE_A)
    })
    rerender(
      <TooltipProvider>
        <NativeChatImageTile
          block={{ type: 'image-ref', path: imgPath }}
          onOpen={() => {}}
          runtimeContext={REMOTE_CONTEXT}
          stagedScope={SCOPE_A}
        />
      </TooltipProvider>
    )
    expect(callRuntimeRpc).not.toHaveBeenCalled()
  })
})

describe('scoped pending attachment preview routing', () => {
  it('authorizes staged reads only in the owning scope and pending row, routes staged HTML to preview without workspace menu, and closes on release', async () => {
    const htmlPath = '/Users/demo/report.html'
    const extlessPath = '/Users/demo/Makefile'
    stageNativeChatDraftFile(SCOPE_A, htmlPath)
    stageNativeChatDraftFile(SCOPE_A, extlessPath)
    stageNativeChatDraftFile(SCOPE_A, '/Users/demo/shared.png')

    // Another chat's scope never authorizes local reads for the same path.
    expect(
      isStagedTranscriptImage({ type: 'image-ref', path: '/Users/demo/shared.png' }, SCOPE_A)
    ).toBe(true)
    expect(
      isStagedTranscriptImage({ type: 'image-ref', path: '/Users/demo/shared.png' }, SCOPE_B)
    ).toBe(false)

    const onLinkClick = vi.fn()
    const renderRow = (id: string, text: string) => {
      const message: NativeChatMessage = {
        id,
        role: 'user',
        source: id.startsWith('pending:') ? 'scrape' : 'transcript',
        timestamp: 1,
        blocks: [{ type: 'text', text }]
      }
      const content = deriveNativeChatRowContent(message.blocks)
      return render(
        <TooltipProvider>
          <NativeChatMarkdownImageOwnerContext.Provider value={OWNER_A}>
            <NativeChatLinkClickContext.Provider value={onLinkClick}>
              <NativeChatUserMessageRow
                message={message}
                markdown={content.markdown}
                prose={content.prose}
                rowRef={createRef()}
                onRefolded={() => {}}
                runtimeContext={REMOTE_CONTEXT}
                structuredAttachments
              />
            </NativeChatLinkClickContext.Provider>
          </NativeChatMarkdownImageOwnerContext.Provider>
        </TooltipProvider>
      )
    }

    // Pending row in owning chat renders extensionless + HTML cards and opens HTML in preview (no workspace menu, no link handler).
    const pending = renderRow('pending:1', `@${htmlPath} @${extlessPath}`)
    expect(screen.getByText('Makefile')).toBeTruthy()
    fireEvent.click(screen.getByText('report.html'))
    expect(onLinkClick).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    // Releasing the staged file closes the open preview immediately without falling back to the host.
    act(() => {
      releaseNativeChatStagedFiles(SCOPE_A)
    })
    expect(isStagedTranscriptImage({ type: 'image-ref', path: htmlPath }, SCOPE_A)).toBe(false)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    pending.unmount()

    // A settled (non-pending) transcript row does NOT treat a path staged in the composer as a local staged card.
    stageNativeChatDraftFile(SCOPE_A, extlessPath)
    renderRow('msg-settled-1', `@${extlessPath}`)
    expect(screen.queryByRole('button', { name: /Makefile/ })).toBeNull()
  })

  it('hides Annotate in the viewer toolbar for client-local staged images while keeping Fit', async () => {
    const [token] = holdBrowserAttachmentFiles([
      new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'], 'shot.svg', {
        type: 'image/svg+xml'
      })
    ])
    stageNativeChatDraftFile(SCOPE_A, token)
    render(
      <TooltipProvider>
        <NativeChatImageViewer
          blocks={[{ type: 'image-ref', path: token, alt: 'shot.png' }]}
          index={0}
          onIndexChange={() => {}}
          runtimeContext={REMOTE_CONTEXT}
          stagedScope={SCOPE_A}
        />
      </TooltipProvider>
    )
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /Annotate/i })).toBeNull()
    expect(screen.getByRole('button', { name: /Fit|Zoom/i })).toBeTruthy()
  })

  it('keeps Save enabled on over-budget client-local previews while hiding Retry', async () => {
    const movPath = '/Users/demo/demo-recording.mov'
    stageNativeChatDraftFile(SCOPE_A, movPath)
    vi.mocked(window.api.fs.readFileChunk).mockResolvedValue({
      contentBase64: '',
      bytesRead: 0,
      eof: false,
      size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
      mtime: 1000,
      ctime: 900
    })
    render(
      <TooltipProvider>
        <NativeChatAttachmentPreview
          path={movPath}
          stagedScope={SCOPE_A}
          target={REMOTE_TARGET}
          runtimeContext={REMOTE_CONTEXT}
          onClose={() => {}}
        />
      </TooltipProvider>
    )
    await waitFor(() => expect(screen.getByText('This file is too large to preview.')).toBeTruthy())
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    const saveButton = screen.getByRole('button', { name: /Save/i })
    expect(saveButton.hasAttribute('disabled')).toBe(false)
  })

  it('saves an over-budget staged file (>50 MiB) without failing the chunk size schema', async () => {
    const overSize = AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1
    const movPath = '/Users/demo/large-recording.mov'
    stageNativeChatDraftFile(SCOPE_A, movPath)
    vi.mocked(window.api.fs.readFileChunk).mockImplementation(async (args) => {
      const length = Math.min(args.length, Math.max(0, overSize - args.offset))
      return {
        contentBase64: btoa('a'.repeat(length)),
        bytesRead: length,
        eof: args.offset + length >= overSize,
        size: overSize,
        mtime: 1000,
        ctime: 900
      }
    })
    const reader = createChatAttachmentReader(
      REMOTE_TARGET,
      undefined,
      SCOPE_A,
      Number.MAX_SAFE_INTEGER
    )
    const iter = attachmentBase64Ranges((req) => reader(req), movPath, Number.MAX_SAFE_INTEGER)
    const firstRange = await iter.next()
    expect(firstRange.done).toBe(false)
    expect(firstRange.value?.size).toBe(overSize)
    await iter.return?.(undefined)

    saveNativeChatAttachment.mockImplementationOnce(
      async (_name: string, ranges: AsyncIterable<string>) => {
        const it = ranges[Symbol.asyncIterator]()
        const chunk = await it.next()
        expect(chunk.done).toBe(false)
        await it.return?.()
      }
    )
    render(
      <TooltipProvider>
        <NativeChatAttachmentPreview
          path={movPath}
          stagedScope={SCOPE_A}
          target={REMOTE_TARGET}
          runtimeContext={REMOTE_CONTEXT}
          onClose={() => {}}
        />
      </TooltipProvider>
    )
    await waitFor(() => expect(screen.getByText('This file is too large to preview.')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Save/i }))
    await waitFor(() => expect(saveNativeChatAttachment).toHaveBeenCalledTimes(1))
    // Only the preview's own over-budget alert is present; no save error alert appeared.
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('passes held browser Files directly as a Blob to web Save without chunk buffering', async () => {
    isWebClientLocation.mockReturnValue(true)
    const heldFile = new File(['video'], 'huge.mov', { type: 'video/quicktime' })
    Object.defineProperty(heldFile, 'size', { value: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1 })
    const [token] = holdBrowserAttachmentFiles([heldFile])
    stageNativeChatDraftFile(SCOPE_A, token)
    saveNativeChatAttachment.mockResolvedValueOnce(undefined)

    render(
      <TooltipProvider>
        <NativeChatAttachmentPreview
          path={token}
          stagedScope={SCOPE_A}
          target={REMOTE_TARGET}
          runtimeContext={REMOTE_CONTEXT}
          onClose={() => {}}
        />
      </TooltipProvider>
    )
    await waitFor(() => expect(screen.getByText('This file is too large to preview.')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: /Save/i }))
    await waitFor(() => expect(saveNativeChatAttachment).toHaveBeenCalledTimes(1))
    expect(saveNativeChatAttachment.mock.calls[0]?.[1]).toBe(heldFile)
  })

  it('hides Annotate on paired staged comment/composer image chips while keeping client-local preview', async () => {
    const [token] = holdBrowserAttachmentFiles([
      new File(['<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'], 'chip.svg', {
        type: 'image/svg+xml'
      })
    ])
    stageNativeChatDraftFile(SCOPE_A, token)
    render(
      <TooltipProvider>
        <NativeChatImageAttachmentPreview
          attachment={{ id: 'img-1', path: token, previewUrl: 'blob:demo' }}
          notesScopeKey={SCOPE_A}
          hostEnvironmentId="env-remote"
          number={1}
          onRemove={() => {}}
        />
      </TooltipProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: /View image/i }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /Annotate/i })).toBeNull()
    expect(screen.getByRole('button', { name: /Fit|Zoom/i })).toBeTruthy()
  })

  it('maps all three staged read errors to intent-named localization keys', () => {
    const seenKeys: string[] = []
    const t = (key: string, fallback?: string) => {
      seenKeys.push(key)
      return `[${key}] ${fallback ?? ''}`
    }
    expect(
      formatAttachmentPreviewError('This attachment is no longer pending on this device.', t)
    ).toContain('components.native-chat.textAttachmentPreview.stagedExpired')
    expect(formatAttachmentPreviewError('Attachment changed while it was loading.', t)).toContain(
      'components.native-chat.textAttachmentPreview.stagedChanged'
    )
    expect(
      formatAttachmentPreviewError(
        'Unable to read this attachment on this device. The file may have been removed or changed.',
        t
      )
    ).toContain('components.native-chat.textAttachmentPreview.stagedReadFailed')
    expect(seenKeys).toEqual([
      'components.native-chat.textAttachmentPreview.stagedExpired',
      'components.native-chat.textAttachmentPreview.stagedChanged',
      'components.native-chat.textAttachmentPreview.stagedReadFailed'
    ])
  })
})
