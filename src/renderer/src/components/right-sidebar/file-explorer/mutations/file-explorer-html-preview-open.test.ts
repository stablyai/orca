import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { BrowserOpenOutcome } from '@/lib/browser/navigation/browser-link-destination'
import type { TreeNode } from '../tree/file-explorer-types'
import { activateFileExplorerNode } from './useFileExplorerHandlers'
import { openFileExplorerHtmlPreviewDrops } from './file-explorer-html-preview-open'

const browser = vi.hoisted(() => ({
  outcome: { status: 'superseded' } as { status: string },
  canShow: true,
  ownerMatches: true,
  openFileInBrowserTab: vi.fn()
}))

vi.mock('@/lib/browser/documents/file-preview', () => ({
  canShowWorkspaceFileBrowserAction: () => browser.canShow,
  openFileInBrowserTab: browser.openFileInBrowserTab
}))
vi.mock('../navigation/file-explorer-operation-owner', () => ({
  requireMatchingFileExplorerOperationRoute: () => {
    if (!browser.ownerMatches) {
      throw new Error('owner changed')
    }
    return { target: { kind: 'local' } }
  },
  getFileExplorerOwnerUnresolvedMessage: () => 'unresolved'
}))
vi.mock('@/runtime/rpc/targets/runtime-client-target', () => ({
  runtimeTargetEnvironmentId: () => null
}))

function fileNode(name: string): TreeNode {
  return {
    name,
    path: `/repo/${name}`,
    relativePath: name,
    isDirectory: false,
    depth: 0,
    operationOwner: { kind: 'local' }
  } as TreeNode
}

async function click(node: TreeNode, source = false): Promise<ReturnType<typeof vi.fn>> {
  const openFile = vi.fn()
  await activateFileExplorerNode({
    node,
    source,
    activeWorktreeId: 'wt-1',
    openFile,
    toggleDir: vi.fn(),
    loadDir: vi.fn(),
    statPath: vi.fn(),
    markPathAsDirectory: vi.fn(),
    setSelectedPath: vi.fn()
  })
  return openFile
}

function setHtmlDefaultView(mode: 'source' | 'preview' | undefined): void {
  useAppStore.setState({
    settings: { ...useAppStore.getState().settings, htmlDefaultViewMode: mode }
  } as never)
}

function splitPanes(focusedGroupId: string): void {
  useAppStore.setState({
    groupsByWorktree: {
      'wt-1': [
        { id: 'g1', worktreeId: 'wt-1', activeTabId: 't1', tabOrder: ['t1'] },
        { id: 'g2', worktreeId: 'wt-1', activeTabId: 't2', tabOrder: ['t2'] }
      ]
    },
    unifiedTabsByWorktree: {
      'wt-1': [
        { id: 't1', entityId: 'file-1', groupId: 'g1' },
        { id: 't2', entityId: 'file-2', groupId: 'g2' }
      ]
    },
    activeGroupIdByWorktree: { 'wt-1': focusedGroupId }
  } as never)
}

function openedGroupId(): string | undefined {
  const params = browser.openFileInBrowserTab.mock.calls.at(-1)?.[0]
  return params?.linkContext?.linkIntent?.targetGroupId ?? params?.targetGroupId
}

beforeEach(() => {
  splitPanes('g1')
  browser.outcome = { status: 'superseded' }
  browser.canShow = true
  browser.ownerMatches = true
  browser.openFileInBrowserTab.mockImplementation(
    (params: { onLinkOutcome?: (outcome: BrowserOpenOutcome) => void }) => {
      params.onLinkOutcome?.(browser.outcome as BrowserOpenOutcome)
      return { status: 'browser-tab' }
    }
  )
})

afterEach(() => {
  browser.openFileInBrowserTab.mockReset()
})

describe('activateFileExplorerNode for HTML files', () => {
  it('opens the rendered page instead of the source by default', async () => {
    setHtmlDefaultView(undefined)
    const openFile = await click(fileNode('report.html'))
    expect(openFile).not.toHaveBeenCalled()
    expect(browser.openFileInBrowserTab).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/repo/report.html', worktreeId: 'wt-1' })
    )
  })

  it('opens the source when the user chose Source, for View File, and for other files', async () => {
    setHtmlDefaultView('source')
    expect(await click(fileNode('report.html'))).toHaveBeenCalledTimes(1)
    setHtmlDefaultView('preview')
    expect(await click(fileNode('report.html'), true)).toHaveBeenCalledTimes(1)
    expect(await click(fileNode('notes.md'))).toHaveBeenCalledTimes(1)
    expect(browser.openFileInBrowserTab).not.toHaveBeenCalled()
  })

  it('opens the page in the focused pane of a split, not the first one', async () => {
    setHtmlDefaultView('preview')
    splitPanes('g2')
    await click(fileNode('report.html'))
    expect(openedGroupId()).toBe('g2')
  })

  it('opens a dropped page in the pane it was dropped on', () => {
    setHtmlDefaultView('preview')
    splitPanes('g1')
    const left = openFileExplorerHtmlPreviewDrops(
      'wt-1',
      'g2',
      ['/repo/report.html', '/repo/main.ts'],
      vi.fn()
    )
    expect(left).toEqual(['/repo/main.ts'])
    expect(openedGroupId()).toBe('g2')
  })

  it('falls back to the source when no page could open', async () => {
    setHtmlDefaultView('preview')
    browser.outcome = { status: 'failed' }
    const openFile = await click(fileNode('report.htm'))
    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/repo/report.htm', mode: 'edit' }),
      expect.objectContaining({ preview: true })
    )
  })

  it('opens the source when this workspace cannot show a page', async () => {
    setHtmlDefaultView('preview')
    browser.canShow = false
    expect(await click(fileNode('report.html'))).toHaveBeenCalledTimes(1)
    expect(browser.openFileInBrowserTab).not.toHaveBeenCalled()
  })

  it('opens nothing when the row owner no longer matches the workspace', async () => {
    setHtmlDefaultView('preview')
    browser.ownerMatches = false
    expect(await click(fileNode('report.html'))).not.toHaveBeenCalled()
    expect(browser.openFileInBrowserTab).not.toHaveBeenCalled()
  })

  it('opens the page straight into a focused pane that has no active tab', async () => {
    setHtmlDefaultView('preview')
    useAppStore.setState({
      groupsByWorktree: { 'wt-1': [{ id: 'g3', worktreeId: 'wt-1', tabOrder: [] }] },
      activeGroupIdByWorktree: { 'wt-1': 'g3' }
    } as never)
    await click(fileNode('report.html'))
    const params = browser.openFileInBrowserTab.mock.calls.at(-1)?.[0]
    expect(params).toMatchObject({ filePath: '/repo/report.html', targetGroupId: 'g3' })
    expect(params?.linkContext).toBeUndefined()
  })

  it('opens the source when opening the page throws', async () => {
    setHtmlDefaultView('preview')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    browser.openFileInBrowserTab.mockImplementation(() => {
      throw new Error('boom')
    })
    expect(await click(fileNode('report.html'))).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: '/repo/report.html', mode: 'edit' }),
      expect.anything()
    )
    consoleError.mockRestore()
  })
})
