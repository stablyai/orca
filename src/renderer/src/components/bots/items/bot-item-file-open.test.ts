import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { statUserOpenedPath } from '@/lib/files/access/user-opened-local-path'
import { revealInFileManager } from '@/lib/files/os-open/reveal-in-file-manager'
import { readHostBots } from '@/lib/bot-catalog-snapshot'
import { resolveHostWorkspaceFile } from '@/components/terminal-pane/host-files/terminal-host-workspace-file'
import { openTerminalHtmlFileInBrowser } from '@/components/terminal-pane/links/files/terminal-file-link-browser-open'
import { openLinkedFileInEditor } from '@/components/terminal-pane/links/files/terminal-file-link-editor-open'
import {
  downloadAndOpenRemoteTerminalFile,
  downloadRemoteTerminalFile
} from '@/components/terminal-pane/links/files/terminal-remote-file-download-open'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import { PATH_OUTSIDE_ALLOWED_DIRECTORIES } from '../../../../../shared/file-access/local-file-access'
import {
  handleBotItemFileLinkClick,
  type BotItemFileContext,
  type BotItemFileLinkClickEvent
} from './bot-item-file-open'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))
vi.mock('@/lib/files/access/user-opened-local-path', () => ({ statUserOpenedPath: vi.fn() }))
vi.mock('@/lib/files/os-open/reveal-in-file-manager', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, revealInFileManager: vi.fn(async () => true) }
})
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readHostBots: vi.fn(() => []) }))
vi.mock('@/components/terminal-pane/host-files/terminal-host-workspace-file', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, resolveHostWorkspaceFile: vi.fn(async () => null) }
})
vi.mock('@/components/terminal-pane/links/files/terminal-file-link-browser-open', () => ({
  openTerminalHtmlFileInBrowser: vi.fn(() => true)
}))
vi.mock('@/components/terminal-pane/links/files/terminal-file-link-editor-open', () => ({
  isExplicitEditorScopeKept: vi.fn(() => true),
  openLinkedFileInEditor: vi.fn(() => 'tab-opened')
}))
vi.mock('@/components/terminal-pane/links/files/terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: vi.fn(async () => true),
  downloadRemoteTerminalFile: vi.fn(async () => true),
  downloadRemoteTerminalFolder: vi.fn(async () => true)
}))

const LOCAL_CTX: BotItemFileContext = {
  fileLinkContext: {
    worktreeId: 'folder:fw-cos',
    worktreePath: '/bots/cos',
    runtimeEnvironmentId: null,
    sourceTabId: 'tab-cos'
  },
  runtimeContext: {
    worktreeId: 'folder:fw-cos',
    worktreePath: '/bots/cos',
    target: { kind: 'local' }
  }
}

const REMOTE_CTX: BotItemFileContext = {
  fileLinkContext: {
    worktreeId: 'folder:fw-remote',
    worktreePath: '/srv/bots/cos',
    runtimeEnvironmentId: 'paired-studio',
    sourceTabId: 'tab-remote'
  },
  runtimeContext: {
    worktreeId: 'folder:fw-remote',
    worktreePath: '/srv/bots/cos',
    target: { kind: 'environment', environmentId: 'paired-studio' }
  }
}

function makeClickEvent(
  overrides: Partial<{
    button: number
    metaKey: boolean
    ctrlKey: boolean
    shiftKey: boolean
    altKey: boolean
    detail: number
    clientX: number
    clientY: number
  }> = {}
): BotItemFileLinkClickEvent {
  return {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    detail: 1,
    clientX: 40,
    clientY: 80,
    currentTarget: {
      isConnected: false,
      focus: vi.fn(),
      getBoundingClientRect: () => DOMRect.fromRect({ x: 10, y: 0, width: 80, height: 20 })
    },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides
  }
}

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

const initialState = useAppStore.getState()
const openFilePathMock = vi.fn(async () => true)

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Orca' })
  vi.stubGlobal('window', {
    ...globalThis.window,
    api: { shell: { openFilePath: openFilePathMock } }
  })
  useAppStore.setState({
    ...initialState,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'fw-cos', name: 'CoS', folderPath: '/bots/cos' }),
      makeFolderWorkspace({
        id: 'fw-remote',
        name: 'Remote CoS',
        folderPath: '/srv/bots/cos',
        executionHostId: 'runtime:paired-studio'
      })
    ]
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initialState)
})

describe('handleBotItemFileLinkClick invariants', () => {
  it('refuses lexical escapes synchronously without opening popover or calling any opener', () => {
    const request = vi.fn()
    const host = { request, rootRef: { current: null } }
    const isPreviousRequestCurrent = beginLinkOpenRequest()

    for (const badPath of ['../secret.html', '/etc/hosts']) {
      handleBotItemFileLinkClick(badPath, LOCAL_CTX, makeClickEvent(), host)
    }

    expect(isPreviousRequestCurrent()).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(statUserOpenedPath).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(openLinkedFileInEditor).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(2)
  })

  it('produces standard local HTML, remote paired HTML, and non-HTML popover actions', () => {
    const requests: LinkActionRequest[] = []
    const host = {
      request: (req: LinkActionRequest) => requests.push(req),
      rootRef: { current: null }
    }

    handleBotItemFileLinkClick('report.html', LOCAL_CTX, makeClickEvent(), host)
    handleBotItemFileLinkClick('report.html', REMOTE_CTX, makeClickEvent(), host)
    handleBotItemFileLinkClick('notes.md', LOCAL_CTX, makeClickEvent(), host)
    handleBotItemFileLinkClick('notes.md', REMOTE_CTX, makeClickEvent(), host)

    const [localHtml, remoteHtml, localMd, remoteMd] = requests

    expect(localHtml.primary.label).toBe('System Browser')
    expect(localHtml.alternate?.label).toBe('Orca Browser')
    expect((localHtml.secondaryActions ?? []).map((a) => a.label)).toEqual(['Reveal in Finder'])

    expect(remoteHtml.primary.label).toBe('Orca Browser')
    expect(remoteHtml.primary.external).toBe(false)
    expect(remoteHtml.alternate?.label).toBe('Download & open with default app')
    expect((remoteHtml.secondaryActions ?? []).map((a) => a.label)).toEqual(['Download…'])

    expect(localMd.primary.label).toBe('Open file')
    expect(localMd.alternate?.label).toBe('Open with default app')
    expect((localMd.secondaryActions ?? []).map((a) => a.label)).toEqual(['Reveal in Finder'])

    expect(remoteMd.primary.label).toBe('Open file')
    expect(remoteMd.alternate?.label).toBe('Download & open with default app')
    expect((remoteMd.secondaryActions ?? []).map((a) => a.label)).toEqual(['Download…'])
  })

  it('refuses local symlink escapes and directories on every popover action and modifier click', async () => {
    for (const badStat of [
      { isDirectory: false, escapesWorktree: true },
      { isDirectory: true, escapesWorktree: false }
    ]) {
      vi.clearAllMocks()
      vi.mocked(statUserOpenedPath).mockResolvedValue(badStat)

      const requests: LinkActionRequest[] = []
      const host = {
        request: (req: LinkActionRequest) => requests.push(req),
        rootRef: { current: null }
      }

      handleBotItemFileLinkClick('escape.html', LOCAL_CTX, makeClickEvent(), host)
      const htmlReq = requests[0]
      await htmlReq.primary.run()
      await htmlReq.alternate?.run()
      for (const action of htmlReq.secondaryActions ?? []) {
        await action.run()
      }

      handleBotItemFileLinkClick('escape.md', LOCAL_CTX, makeClickEvent(), host)
      const mdReq = requests[1]
      await mdReq.primary.run()
      await mdReq.alternate?.run()

      handleBotItemFileLinkClick('escape.html', LOCAL_CTX, makeClickEvent({ metaKey: true }), host)
      handleBotItemFileLinkClick(
        'escape.html',
        LOCAL_CTX,
        makeClickEvent({ metaKey: true, shiftKey: true }),
        host
      )
      await flush()

      expect(openFilePathMock).not.toHaveBeenCalled()
      expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
      expect(openLinkedFileInEditor).not.toHaveBeenCalled()
      expect(revealInFileManager).not.toHaveBeenCalled()
      expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalled()
    }
  })

  it('refuses remote paired symlink escapes cleanly without cross-workspace resolution or download', async () => {
    vi.mocked(statUserOpenedPath).mockRejectedValue(new Error(PATH_OUTSIDE_ALLOWED_DIRECTORIES))
    const requests: LinkActionRequest[] = []
    const host = {
      request: (req: LinkActionRequest) => requests.push(req),
      rootRef: { current: null }
    }

    handleBotItemFileLinkClick('escape.html', REMOTE_CTX, makeClickEvent(), host)
    const remoteReq = requests[0]
    await remoteReq.primary.run()
    await remoteReq.alternate?.run()
    for (const action of remoteReq.secondaryActions ?? []) {
      await action.run()
    }
    await flush()

    expect(resolveHostWorkspaceFile).not.toHaveBeenCalled()
    expect(openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()
    expect(downloadRemoteTerminalFile).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("isn't in this bot's folder"))
  })

  it('resolves reassigned same-host bot-folder absolute paths to the owning bot workspace', async () => {
    vi.mocked(readHostBots).mockReturnValue([
      { ...fixtureCos, id: 'bot-other', folderWorkspaceId: 'fw-other' }
    ])
    useAppStore.setState({
      folderWorkspaces: [
        ...useAppStore.getState().folderWorkspaces,
        makeFolderWorkspace({ id: 'fw-other', name: 'Design Bot', folderPath: '/bots/design' })
      ]
    })
    vi.mocked(statUserOpenedPath).mockResolvedValue({ isDirectory: false, escapesWorktree: false })

    const requests: LinkActionRequest[] = []
    const host = {
      request: (req: LinkActionRequest) => requests.push(req),
      rootRef: { current: null }
    }

    handleBotItemFileLinkClick('/bots/design/mock.html', LOCAL_CTX, makeClickEvent(), host)
    expect(requests).toHaveLength(1)
    expect(requests[0].destination).toBe('/bots/design/mock.html')

    await requests[0].alternate?.run()
    await flush()

    expect(statUserOpenedPath).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeId: 'folder:fw-other', worktreePath: '/bots/design' }),
      '/bots/design/mock.html'
    )
  })
})
