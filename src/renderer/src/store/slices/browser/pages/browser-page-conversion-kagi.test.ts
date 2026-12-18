import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { resolveBrowserAddressBarSubmission } from '@/components/browser-pane/navigate/browser-address-bar-navigation'
import {
  advanceAcrossBrowserPageConversion,
  returnAcrossBrowserPageConversion
} from '@/lib/browser/history/browser-page-conversion-history'
import {
  discardKagiPrivateInitialNavigation,
  takeKagiPrivateInitialNavigation
} from '@/lib/kagi-private-initial-navigation'
import { buildBrowserSessionData } from '@/lib/workspace/persistence/workspace-session-browser-tabs'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { ORCA_BROWSER_BLANK_URL } from '../../../../../../shared/browser/browser-blank-page'
import type {
  BrowserPage,
  BrowserPageDocLocation,
  BrowserWorkspace
} from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply({
    ...(await importOriginal<typeof RuntimeRpcCallModule>()),
    callRuntimeRpc: vi.fn().mockResolvedValue({ ok: true })
  })
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

const INITIAL_STORE_STATE = {
  browserTabsByWorktree: useAppStore.getState().browserTabsByWorktree,
  browserPagesByWorkspace: useAppStore.getState().browserPagesByWorkspace,
  recentlyClosedBrowserPagesByWorkspace:
    useAppStore.getState().recentlyClosedBrowserPagesByWorkspace,
  browserDefaultSearchEngine: useAppStore.getState().browserDefaultSearchEngine,
  browserKagiSessionLink: useAppStore.getState().browserKagiSessionLink,
  unifiedTabsByWorktree: useAppStore.getState().unifiedTabsByWorktree,
  folderWorkspaces: useAppStore.getState().folderWorkspaces
}

const queuedIdsToClean: string[] = []
let main: TabsDrawnFromMain | undefined

afterEach(() => {
  main?.close()
  main = undefined
  for (const id of queuedIdsToClean.splice(0)) {
    discardKagiPrivateInitialNavigation(id)
  }
  useAppStore.setState(INITIAL_STORE_STATE)
})

async function seedDocPreview(params: {
  worktreeId: string
  workspaceId: string
  pageId: string
  filePath: string
  executionHostId?: `runtime:${string}`
}): Promise<{ docLocation: BrowserPageDocLocation }> {
  main?.close()
  main = undefined
  const docLocation: BrowserPageDocLocation = {
    kind: 'workspace-doc',
    worktreeId: params.worktreeId,
    filePath: params.filePath
  }
  const page: BrowserPage = {
    id: params.pageId,
    workspaceId: params.workspaceId,
    worktreeId: params.worktreeId,
    url: ORCA_BROWSER_BLANK_URL,
    title: 'report.html',
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    browserRuntimeEnvironmentId: null,
    docLocation
  }
  const workspace: BrowserWorkspace = {
    id: params.workspaceId,
    worktreeId: params.worktreeId,
    sessionProfileId: null,
    sessionPartition: null,
    activePageId: params.pageId,
    pageIds: [params.pageId],
    url: page.url,
    title: page.title,
    loading: false,
    faviconUrl: null,
    canGoBack: false,
    canGoForward: false,
    loadError: null,
    createdAt: 1,
    docLocation
  }
  const folderId = params.worktreeId.replace(/^folder:/, '')
  useAppStore.setState({
    browserTabsByWorktree: { [params.worktreeId]: [workspace] },
    browserPagesByWorkspace: { [params.workspaceId]: [page] },
    recentlyClosedBrowserPagesByWorkspace: {},
    unifiedTabsByWorktree: {
      [params.worktreeId]: [
        {
          id: `tab-${params.workspaceId}`,
          entityId: params.workspaceId,
          groupId: 'group-1',
          worktreeId: params.worktreeId,
          contentType: 'browser',
          label: page.title,
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    groupsByWorktree: {
      [params.worktreeId]: [
        {
          id: 'group-1',
          worktreeId: params.worktreeId,
          activeTabId: `tab-${params.workspaceId}`,
          tabOrder: [`tab-${params.workspaceId}`]
        }
      ]
    },
    layoutByWorktree: {
      [params.worktreeId]: { type: 'leaf', groupId: 'group-1' }
    },
    activeGroupIdByWorktree: { [params.worktreeId]: 'group-1' },
    folderWorkspaces: [
      {
        id: folderId,
        projectGroupId: 'group-1',
        name: folderId,
        folderPath: '/docs',
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1,
        ...(params.executionHostId ? { executionHostId: params.executionHostId } : {})
      }
    ]
  })
  if (!params.executionHostId) {
    main = await drawTabsFromMain(useAppStore)
  }
  return { docLocation }
}

describe('convertBrowserPage Kagi private initial navigation', () => {
  it('carries generated and pasted Kagi session URLs once on local folder doc-preview conversion without persisting tokens', async () => {
    const worktreeId = folderWorkspaceKey('local-docs')
    useAppStore.setState({
      browserDefaultSearchEngine: 'kagi',
      browserKagiSessionLink: 'https://kagi.com/search?token=tok-gen-1'
    })

    await seedDocPreview({
      worktreeId,
      workspaceId: 'bw-gen',
      pageId: 'doc-gen',
      filePath: '/docs/report.html'
    })
    const generated = resolveBrowserAddressBarSubmission('orca preview search', {
      allowFileUrls: false
    })
    expect(generated).toEqual({
      status: 'navigate',
      url: 'https://kagi.com/search?token=tok-gen-1&q=orca+preview+search'
    })
    if (generated.status !== 'navigate') {
      throw new Error('Expected navigate submission')
    }
    const convertedGenerated = useAppStore
      .getState()
      .convertBrowserPage('doc-gen', { kind: 'web', url: generated.url })
    await main!.settle()
    expect(convertedGenerated).not.toBeNull()
    queuedIdsToClean.push(convertedGenerated!.id)
    expect(convertedGenerated!.url).toBe('https://kagi.com/search?q=orca+preview+search')
    expect(takeKagiPrivateInitialNavigation(convertedGenerated!.id, convertedGenerated!.url)).toBe(
      'https://kagi.com/search?token=tok-gen-1&q=orca+preview+search'
    )
    expect(takeKagiPrivateInitialNavigation(convertedGenerated!.id, convertedGenerated!.url)).toBe(
      'https://kagi.com/search?q=orca+preview+search'
    )
    const serializedGen = buildBrowserSessionData(
      useAppStore.getState().browserTabsByWorktree,
      useAppStore.getState().browserPagesByWorkspace,
      {},
      {},
      {}
    )
    expect(JSON.stringify(serializedGen)).not.toContain('tok-gen-1')

    await seedDocPreview({
      worktreeId,
      workspaceId: 'bw-paste',
      pageId: 'doc-paste',
      filePath: '/docs/report.html'
    })
    const pasted = resolveBrowserAddressBarSubmission(
      'https://kagi.com/search?q=pasted+term&token=tok-paste-2#top',
      { allowFileUrls: false }
    )
    expect(pasted).toEqual({
      status: 'navigate',
      url: 'https://kagi.com/search?q=pasted+term&token=tok-paste-2#top'
    })
    if (pasted.status !== 'navigate') {
      throw new Error('Expected navigate submission')
    }
    const convertedPasted = useAppStore
      .getState()
      .convertBrowserPage('doc-paste', { kind: 'web', url: pasted.url })
    await main!.settle()
    expect(convertedPasted).not.toBeNull()
    queuedIdsToClean.push(convertedPasted!.id)
    expect(convertedPasted!.url).toBe('https://kagi.com/search?q=pasted+term#top')
    expect(takeKagiPrivateInitialNavigation(convertedPasted!.id, convertedPasted!.url)).toBe(
      'https://kagi.com/search?q=pasted+term&token=tok-paste-2#top'
    )
    expect(takeKagiPrivateInitialNavigation(convertedPasted!.id, convertedPasted!.url)).toBe(
      'https://kagi.com/search?q=pasted+term#top'
    )
    const serializedPaste = buildBrowserSessionData(
      useAppStore.getState().browserTabsByWorktree,
      useAppStore.getState().browserPagesByWorkspace,
      {},
      {},
      {}
    )
    expect(JSON.stringify(serializedPaste)).not.toContain('tok-paste-2')
  })

  it('never replays tokens across Back/Forward history legs, conversion away, or close/Undo', async () => {
    const worktreeId = folderWorkspaceKey('local-history')
    const raw = 'https://kagi.com/search?token=tok-hist-3&q=history'
    const safe = 'https://kagi.com/search?q=history'
    await seedDocPreview({
      worktreeId,
      workspaceId: 'bw-hist',
      pageId: 'doc-hist',
      filePath: '/docs/report.html'
    })

    const webPage = useAppStore.getState().convertBrowserPage('doc-hist', {
      kind: 'web',
      url: raw
    })
    await main!.settle()
    expect(webPage?.convertedFrom?.kind).toBe('workspace-doc')
    queuedIdsToClean.push(webPage!.id)

    // Convert Back before webPage even mounts: old queued token must be discarded and provenance stays redacted.
    returnAcrossBrowserPageConversion(webPage!.id, webPage!.convertedFrom!)
    await main!.settle()
    expect(takeKagiPrivateInitialNavigation(webPage!.id, safe)).toBe(safe)
    const backPage = useAppStore.getState().browserPagesByWorkspace['bw-hist']?.[0]
    expect(backPage?.convertedTo).toEqual({
      kind: 'url',
      url: safe,
      browserRuntimeEnvironmentId: null
    })

    advanceAcrossBrowserPageConversion(backPage!.id, backPage!.convertedTo!)
    await main!.settle()
    const forwardPage = useAppStore.getState().browserPagesByWorkspace['bw-hist']?.[0]
    expect(forwardPage?.url).toBe(safe)
    expect(takeKagiPrivateInitialNavigation(forwardPage!.id, safe)).toBe(safe)

    // Even a direct history-advance leg with a token-bearing URL must never queue a bearer.
    returnAcrossBrowserPageConversion(forwardPage!.id, forwardPage!.convertedFrom!)
    await main!.settle()
    const backAgain = useAppStore.getState().browserPagesByWorkspace['bw-hist']?.[0]
    const directForward = useAppStore
      .getState()
      .convertBrowserPage(backAgain!.id, { kind: 'web', url: raw }, { leg: 'history-advance' })
    await main!.settle()
    expect(directForward?.url).toBe(safe)
    expect(takeKagiPrivateInitialNavigation(directForward!.id, safe)).toBe(safe)

    // Close before mount discards queued token, and Undo restores redacted state without replaying.
    await seedDocPreview({
      worktreeId,
      workspaceId: 'bw-undo',
      pageId: 'doc-undo',
      filePath: '/docs/report.html'
    })
    const beforeClose = useAppStore.getState().convertBrowserPage('doc-undo', {
      kind: 'web',
      url: 'https://kagi.com/search?token=tok-undo-4&q=undo'
    })
    await main!.settle()
    const safeUndo = 'https://kagi.com/search?q=undo'
    useAppStore.getState().closeBrowserPage(beforeClose!.id)
    await main!.settle()
    expect(takeKagiPrivateInitialNavigation(beforeClose!.id, safeUndo)).toBe(safeUndo)

    const reopened = useAppStore.getState().reopenClosedBrowserPage('bw-undo')
    await main!.settle()
    expect(reopened?.url).toBe(safeUndo)
    expect(takeKagiPrivateInitialNavigation(reopened!.id, safeUndo)).toBe(safeUndo)
  })

  it('supports client-local conversion on a remote-owned workspace and skips local queueing for explicit remote runtime targets', async () => {
    const remoteWorktreeId = folderWorkspaceKey('remote-docs')
    await seedDocPreview({
      worktreeId: remoteWorktreeId,
      workspaceId: 'bw-remote-local',
      pageId: 'doc-remote-local',
      filePath: '/docs/report.html',
      executionHostId: 'runtime:env-remote'
    })

    const convertedLocal = useAppStore.getState().convertBrowserPage('doc-remote-local', {
      kind: 'web',
      url: 'https://kagi.com/search?token=tok-remote-5&q=remote'
    })
    expect(convertedLocal).not.toBeNull()
    queuedIdsToClean.push(convertedLocal!.id)
    expect(convertedLocal!.browserRuntimeEnvironmentId).toBeNull()
    expect(convertedLocal!.url).toBe('https://kagi.com/search?q=remote')
    expect(takeKagiPrivateInitialNavigation(convertedLocal!.id, convertedLocal!.url)).toBe(
      'https://kagi.com/search?token=tok-remote-5&q=remote'
    )
    expect(takeKagiPrivateInitialNavigation(convertedLocal!.id, convertedLocal!.url)).toBe(
      'https://kagi.com/search?q=remote'
    )
    const serialized = buildBrowserSessionData(
      useAppStore.getState().browserTabsByWorktree,
      useAppStore.getState().browserPagesByWorkspace,
      {},
      {},
      {}
    )
    expect(JSON.stringify(serialized)).not.toContain('tok-remote-5')

    await seedDocPreview({
      worktreeId: remoteWorktreeId,
      workspaceId: 'bw-remote-host',
      pageId: 'doc-remote-host',
      filePath: '/docs/report.html',
      executionHostId: 'runtime:env-remote'
    })
    const convertedRemote = useAppStore.getState().convertBrowserPage('doc-remote-host', {
      kind: 'web',
      url: 'https://kagi.com/search?token=tok-remote-6&q=remote',
      browserRuntimeEnvironmentId: 'env-remote'
    })
    expect(convertedRemote?.browserRuntimeEnvironmentId).toBe('env-remote')
    expect(convertedRemote?.url).toBe('https://kagi.com/search?q=remote')
    expect(takeKagiPrivateInitialNavigation(convertedRemote!.id, convertedRemote!.url)).toBe(
      'https://kagi.com/search?q=remote'
    )
  })
})
