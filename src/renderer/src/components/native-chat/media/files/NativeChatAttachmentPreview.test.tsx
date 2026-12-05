// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { ATTACHMENT_TEXT_COPY_MAX_BYTES } from '../../../../../../shared/attachment-text/attachment-text-source'
import { AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { NativeChatMarkdownImageOwnerContext } from '../images/native-chat-markdown-image-owner'
import { NativeChatAttachmentPreview } from './NativeChatAttachmentPreview'

const STORE = '/Users/u/Library/Application Support/orca/agent-session-attachments'
const stored = (name: string): string => `${STORE}/0b0f1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d/${name}`

const { callRuntimeRpcMock } = vi.hoisted(() => ({
  callRuntimeRpcMock: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: callRuntimeRpcMock
}))

vi.mock('@/components/editor/editor-lazy-views', () => ({
  CsvViewer: ({ filePath }: { filePath: string }) => <div data-testid="csv-viewer">{filePath}</div>,
  ImageViewer: ({ filePath }: { filePath: string }) => (
    <div data-testid="image-viewer">{filePath}</div>
  ),
  MediaViewer: ({ filePath }: { filePath: string }) => (
    <div data-testid="media-viewer">{filePath}</div>
  )
}))

const WORKTREE_ID = 'repo::/repo'
const LOCAL_TARGET = { kind: 'local' } as const
const LOCAL_OWNER = {
  fileLinkContext: {
    worktreeId: WORKTREE_ID,
    worktreePath: '/repo',
    runtimeEnvironmentId: null
  },
  runtimeContext: {
    target: LOCAL_TARGET,
    worktreeId: WORKTREE_ID,
    worktreePath: '/repo'
  },
  isVisible: true
}

function seedLocalWorkspace(openLinksInApp: boolean) {
  const createBrowserTab = vi.fn<AppState['createBrowserTab']>((worktreeId, url, options) => ({
    id: 'browser-tab-1',
    worktreeId,
    url,
    title: options?.title ?? url,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 0
  }))
  const openFile = vi.fn<AppState['openFile']>(() => 'file-1')
  const worktree: Worktree = {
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
  useAppStore.setState({
    repos: [{ id: 'repo', path: '/repo', displayName: 'repo', badgeColor: '#888', addedAt: 0 }],
    worktreesByRepo: { repo: [worktree] },
    settings: { ...getDefaultSettings('/repo'), openLinksInApp },
    getKnownWorktreeById: (id: string) => (id === WORKTREE_ID ? worktree : undefined),
    createBrowserTab,
    openFile
  })
  return { createBrowserTab, openFile }
}

function mockStoredFileContent(content: string, reportedSize?: number) {
  const size = reportedSize ?? content.length
  callRuntimeRpcMock.mockImplementation(
    async (_target, method: string, params?: { offset?: number; length?: number }) => {
      if (method === 'status.get') {
        return {
          runtimeId: 'rt-local',
          capabilities: [AGENT_SESSION_TEXT_ATTACHMENT_READ_CAPABILITY]
        }
      }
      if (method === 'agentSessionAttachment.readTextChunk') {
        const offset = params?.offset ?? 0
        const length = params?.length ?? size
        const chunkLength = Math.max(0, Math.min(length, size - offset))
        const chunkText =
          content.length >= chunkLength
            ? content.slice(0, chunkLength)
            : content.padEnd(chunkLength, ' ')
        return {
          snapshot: '0'.repeat(64),
          size,
          bytesRead: chunkLength,
          contentBase64: btoa(chunkText),
          eof: offset + chunkLength >= size
        }
      }
      throw new Error(`Unexpected RPC method: ${method}`)
    }
  )
}

function renderPreview(
  props: { path: string; text?: string; onClose?: () => void },
  withWorkspace = true
) {
  const owner = withWorkspace ? LOCAL_OWNER : null
  return render(
    <TooltipProvider>
      <NativeChatMarkdownImageOwnerContext.Provider value={owner}>
        <NativeChatAttachmentPreview
          path={props.path}
          text={props.text}
          target={LOCAL_TARGET}
          onClose={props.onClose ?? vi.fn()}
        />
      </NativeChatMarkdownImageOwnerContext.Provider>
    </TooltipProvider>
  )
}

function openMoreMenu() {
  const trigger = screen.getByRole('button', { name: 'More actions' })
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
}

let openFilePathMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  if (globalThis.ResizeObserver === undefined) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  openFilePathMock = vi.fn().mockResolvedValue(true)
  Reflect.set(window, 'api', {
    ui: { writeClipboardText: vi.fn().mockResolvedValue(undefined) },
    shell: { openFilePath: openFilePathMock }
  })
})

afterEach(() => {
  cleanup()
  callRuntimeRpcMock.mockReset()
})

describe('NativeChatAttachmentPreview header', () => {
  it('shows Orca browser before system browser for HTML files when openLinksInApp is true', async () => {
    const { createBrowserTab, openFile } = seedLocalWorkspace(true)
    const path = stored('compare.html')
    mockStoredFileContent('<html><body>Hello</body></html>')
    const onClose = vi.fn()

    renderPreview({ path, onClose })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Copy contents' }).hasAttribute('disabled')).toBe(
        false
      )
    )

    openMoreMenu()
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Open in Orca browser',
      'Open in system browser',
      'Open in editor'
    ])

    fireEvent.click(items[0])
    expect(createBrowserTab).toHaveBeenCalledTimes(1)
    expect(createBrowserTab.mock.calls[0][0]).toBe(WORKTREE_ID)
    expect(createBrowserTab.mock.calls[0][1]).toContain('compare.html')
    expect(onClose).toHaveBeenCalledTimes(1)

    openMoreMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in system browser' }))
    expect(openFilePathMock).toHaveBeenCalledWith(path, LOCAL_EXECUTION_HOST_ID)

    openMoreMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Open in editor' }))
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: path,
        worktreeId: WORKTREE_ID,
        mode: 'edit'
      })
    )
  })

  it('orders system browser before Orca browser for HTML files when openLinksInApp is false', async () => {
    seedLocalWorkspace(false)
    mockStoredFileContent('<html></html>')

    renderPreview({ path: stored('report.html') })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Copy contents' }).hasAttribute('disabled')).toBe(
        false
      )
    )

    openMoreMenu()
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual([
      'Open in system browser',
      'Open in Orca browser',
      'Open in editor'
    ])
  })

  it('omits browser actions for non-HTML text files and renders no byte text', async () => {
    seedLocalWorkspace(true)
    mockStoredFileContent('line one\nline two\n', 4182)

    renderPreview({ path: stored('release-notes.txt') })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Copy contents' }).hasAttribute('disabled')).toBe(
        false
      )
    )

    const dialogText = screen.getByRole('dialog').textContent ?? ''
    expect(dialogText).not.toMatch(/\bbytes\b/i)
    expect(dialogText).not.toMatch(/4,182/)

    openMoreMenu()
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Open in editor'])
  })

  it('disables Copy with a "Too large to copy" label and renders no byte count or size strip', async () => {
    seedLocalWorkspace(true)
    mockStoredFileContent('log line\n', ATTACHMENT_TEXT_COPY_MAX_BYTES + 1024)

    renderPreview({ path: stored('trace.log') })

    const copyButton = await screen.findByRole('button', { name: 'Too large to copy' })
    expect(copyButton.hasAttribute('disabled')).toBe(true)

    const dialogText = screen.getByRole('dialog').textContent ?? ''
    expect(dialogText).not.toMatch(/\bbytes\b/i)
    expect(dialogText).not.toMatch(/\bMB\b/)
    expect(dialogText).not.toContain('Too large to copy')
  })

  it('omits the overflow menu for unsaved pasted text', async () => {
    seedLocalWorkspace(true)

    renderPreview({ path: 'pasted-1', text: 'copied snippet' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Copy contents' }).hasAttribute('disabled')).toBe(
        false
      )
    )

    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull()
    expect(screen.getByRole('dialog').textContent ?? '').not.toMatch(/\bbytes\b/i)
  })

  it('uses the shared header without byte text for non-text file previews', async () => {
    seedLocalWorkspace(true)
    mockStoredFileContent('PNGDATA', 4182)

    renderPreview({ path: stored('diagram.png') })
    await screen.findByTestId('image-viewer')

    const dialogText = screen.getByRole('dialog').textContent ?? ''
    expect(dialogText).not.toMatch(/\bbytes\b/i)
    expect(dialogText).not.toMatch(/\b[KM]B\b/)
    expect(dialogText).not.toMatch(/4,182/)

    expect(screen.queryByRole('button', { name: 'Copy contents' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Save file' })).toBeTruthy()
    openMoreMenu()
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Open in editor'])
  })
})
