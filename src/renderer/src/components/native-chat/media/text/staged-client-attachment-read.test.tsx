// @vitest-environment happy-dom

import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { AGENT_SESSION_ATTACHMENT_MAX_BYTES } from '../../../../../../shared/agent-session/agent-session-attachments'
import { AttachmentOverSizeLimitError } from '../../../../../../shared/agent-session/agent-session-attachment-paged-read'
import { attachmentTextChunkSchema } from '../../../../../../shared/attachment-text/attachment-text-source'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import {
  releaseNativeChatStagedFiles,
  stageNativeChatDraftFile
} from '../../drafts/native-chat-draft-attachment-staging'
import { structuredAgentSessionDraftScopeKey } from '../../drafts/native-chat-draft-scope'
import { NativeChatLinkClickContext } from '../../links/actions/native-chat-link-click-context'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { isStagedTranscriptImage } from '../images/transcript-image-source'
import { NativeChatUserMessageRow } from '../../messages/rows/NativeChatUserMessageRow'
import { createChatAttachmentReader } from './native-chat-text-attachment-read'

const callRuntimeRpc = vi.fn()

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => callRuntimeRpc(...args)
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
  Reflect.set(window, 'api', {
    fs: {
      stat: vi.fn().mockResolvedValue({ isDirectory: false, size: 11, mtime: 1000, ctime: 900 }),
      readFileChunk: vi.fn().mockResolvedValue({
        contentBase64: btoa('hello world'),
        bytesRead: 11,
        eof: true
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

    const browserRead = createChatAttachmentReader(REMOTE_TARGET, undefined, {
      scope: SCOPE_A,
      path: token
    })
    const browserChunk = attachmentTextChunkSchema.parse(
      await browserRead({ path: token, offset: 0, length: 64 })
    )
    expect(atob(browserChunk.contentBase64)).toBe('browser bytes')
    expect(browserChunk.size).toBe(13)
    expect(browserChunk.eof).toBe(true)
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    const desktopPath = '/Users/demo/notes.txt'
    stageNativeChatDraftFile(SCOPE_A, desktopPath)
    const desktopRead = createChatAttachmentReader(REMOTE_TARGET, undefined, {
      scope: SCOPE_A,
      path: desktopPath
    })
    const first = attachmentTextChunkSchema.parse(
      await desktopRead({ path: desktopPath, offset: 0, length: 64 })
    )
    expect(atob(first.contentBase64)).toBe('hello world')
    expect(window.api.fs.stat).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: desktopPath, access: { kind: 'user-file' } })
    )
    expect(callRuntimeRpc).not.toHaveBeenCalled()

    // File mutation invalidates the snapshot instead of mixing bytes.
    vi.mocked(window.api.fs.stat).mockResolvedValueOnce({
      isDirectory: false,
      size: 12,
      mtime: 2000
    })
    await expect(
      desktopRead({ path: desktopPath, offset: 0, length: 64, expectedSnapshot: first.snapshot })
    ).rejects.toThrow('Attachment changed')

    // Over-budget files throw AttachmentOverSizeLimitError.
    vi.mocked(window.api.fs.stat).mockResolvedValueOnce({
      isDirectory: false,
      size: AGENT_SESSION_ATTACHMENT_MAX_BYTES + 1,
      mtime: 1000
    })
    await expect(desktopRead({ path: desktopPath, offset: 0, length: 1 })).rejects.toBeInstanceOf(
      AttachmentOverSizeLimitError
    )

    // Releasing the staged scope expires the reader and never falls back to the server.
    releaseNativeChatStagedFiles(SCOPE_A)
    await expect(desktopRead({ path: desktopPath, offset: 0, length: 64 })).rejects.toThrow(
      'no longer pending'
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
})
