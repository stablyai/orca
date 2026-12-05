// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { ATTACHMENT_TEXT_COPY_MAX_BYTES } from '../../../../../../shared/attachment-text/attachment-text-source'
import { AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { NativeChatAttachmentPreview } from './NativeChatAttachmentPreview'

const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments'
const stored = (name: string): string => `${STORE}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/${name}`
const WORKTREE_ID = 'repo::/repo'
const LOCAL_TARGET: RuntimeClientTarget = { kind: 'local' }
const REMOTE_TARGET: RuntimeClientTarget = { kind: 'environment', environmentId: 'env-1' }
const WORKTREE: Worktree = {
  id: WORKTREE_ID,
  repoId: 'repo',
  path: '/repo',
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'main',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0
}

const { callRuntimeRpcMock } = vi.hoisted(() => ({ callRuntimeRpcMock: vi.fn() }))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: callRuntimeRpcMock }))

function makeOwner(target: RuntimeClientTarget, worktreePath = '/repo') {
  return {
    fileLinkContext: {
      worktreeId: WORKTREE_ID,
      worktreePath,
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null
    },
    runtimeContext: { target, worktreeId: WORKTREE_ID, worktreePath },
    isVisible: true
  }
}

function mockStoredFile(content: string, reportedSize = content.length) {
  callRuntimeRpcMock.mockImplementation(
    async (_target, method: string, params?: { offset?: number; length?: number }) => {
      if (method === 'status.get') {
        return { runtimeId: 'rt-1', capabilities: [AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY] }
      }
      if (method === 'agentSessionAttachment.readTextChunk') {
        const offset = params?.offset ?? 0
        const chunkLength = Math.max(
          0,
          Math.min(params?.length ?? reportedSize, reportedSize - offset)
        )
        const chunkText =
          content.length >= chunkLength
            ? content.slice(0, chunkLength)
            : content.padEnd(chunkLength, ' ')
        return {
          snapshot: '0'.repeat(64),
          size: reportedSize,
          bytesRead: chunkLength,
          contentBase64: btoa(chunkText),
          eof: offset + chunkLength >= reportedSize
        }
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }
  )
}

let writeClipboardTextMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  if (globalThis.ResizeObserver === undefined) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  writeClipboardTextMock = vi.fn().mockResolvedValue(undefined)
  Reflect.set(window, 'api', {
    ui: { writeClipboardText: writeClipboardTextMock },
    shell: { openFilePath: vi.fn().mockResolvedValue(true) },
    fs: { stat: vi.fn().mockResolvedValue({ isDirectory: false }) },
    gh: { enqueuePRRefresh: vi.fn().mockResolvedValue(undefined) }
  })
  useAppStore.setState({
    activeWorktreeId: WORKTREE_ID,
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '#888', addedAt: 0 }],
    worktreesByRepo: { repo: [WORKTREE] },
    settings: getDefaultSettings('/repo'),
    getKnownWorktreeById: (id: string) => (id === WORKTREE_ID ? WORKTREE : undefined)
  })
})

afterEach(() => {
  cleanup()
  callRuntimeRpcMock.mockReset()
})

describe('NativeChatAttachmentPreview header guards', () => {
  it('uses nativeChatLinkActions labels and order for remote HTML, and omits menu when link cannot resolve', async () => {
    mockStoredFile('<html></html>')
    const remoteOwner = makeOwner(REMOTE_TARGET)

    const { unmount } = render(
      <TooltipProvider>
        <NativeChatMarkdownImageOwnerContext.Provider value={remoteOwner}>
          <NativeChatAttachmentPreview
            path={stored('remote.html')}
            target={REMOTE_TARGET}
            onClose={vi.fn()}
          />
        </NativeChatMarkdownImageOwnerContext.Provider>
      </TooltipProvider>
    )
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Copy contents' }).getAttribute('aria-disabled')
      ).toBeNull()
    )

    fireEvent.pointerDown(screen.getByRole('button', { name: 'More actions' }), {
      button: 0,
      ctrlKey: false
    })
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Open file',
      'Download & open with default app',
      'Open in editor'
    ])
    unmount()

    const unresolvableOwner = makeOwner(LOCAL_TARGET, '')
    render(
      <TooltipProvider>
        <NativeChatMarkdownImageOwnerContext.Provider value={unresolvableOwner}>
          <NativeChatAttachmentPreview path="\\server" target={LOCAL_TARGET} onClose={vi.fn()} />
        </NativeChatMarkdownImageOwnerContext.Provider>
      </TooltipProvider>
    )
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
  })

  it('guards the Copy size limit with aria-disabled, stable name, and reason description', async () => {
    mockStoredFile('log line\n', ATTACHMENT_TEXT_COPY_MAX_BYTES + 1024)
    const owner = makeOwner(LOCAL_TARGET)

    render(
      <TooltipProvider>
        <NativeChatMarkdownImageOwnerContext.Provider value={owner}>
          <NativeChatAttachmentPreview
            path={stored('trace.log')}
            target={LOCAL_TARGET}
            onClose={vi.fn()}
          />
        </NativeChatMarkdownImageOwnerContext.Provider>
      </TooltipProvider>
    )

    const copyButton = screen.getByRole('button', { name: 'Copy contents' })
    await waitFor(() => {
      const describedBy = copyButton.getAttribute('aria-describedby')
      expect(describedBy).toBeTruthy()
      expect(document.getElementById(describedBy!)?.textContent).toBe('Too large to copy')
    })
    expect(copyButton.getAttribute('aria-disabled')).toBe('true')
    expect(copyButton.hasAttribute('disabled')).toBe(false)

    fireEvent.click(copyButton)
    expect(writeClipboardTextMock).not.toHaveBeenCalled()
  })
})
