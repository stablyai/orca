// Restarted desktop browser handover skips tabs kept on the server and sends missing ones.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserTabClientHost } from '#shared/browser/client-hosting/browser-tab-client-host'
import type {
  PublishedTab,
  PublishedWorkspaceLayout
} from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { LayoutCommand } from '#shared/workspace-layout/workspace-layout-command-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppState } from '@/store/types'
import { buildDiffEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'
import {
  markEditsDropped,
  unmarkDroppedEdits
} from '@/store/slices/editor/closing/edits-dropped-on-close'
import { textOfClosedTab } from '@/store/slices/editor/hydration/moved-project-edits'
import { createServerEditorHandover } from './server-layout-editor-handover'
import {
  ENV,
  HOST_GROUP,
  LEAF_ID,
  NOW,
  serverLayout,
  serverTerminalTab,
  WT
} from './testing/server-layout-frames.test-fixture'

const OWN_HOST = 'desktop-host-a'
const OWN_DEVICE = 'device-a'
const sent = vi.hoisted((): LayoutCommand[] => [])

vi.mock('../../browser/client-hosting/browser-client-host-identity', () => ({
  readBrowserClientHostId: () => OWN_HOST
}))

vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (
    target: { kind: string },
    method: string,
    params: { command: LayoutCommand }
  ) => {
    if (method === 'layout.apply' && target.kind === 'environment') {
      sent.push(params.command)
    }
    return { ok: true, result: {} }
  }
}))

function desktopBrowserTabs(ids: readonly string[]): Partial<AppState> {
  return {
    unifiedTabsByWorktree: {
      [WT]: ids.map((id, i) => ({
        id,
        entityId: id,
        worktreeId: WT,
        contentType: 'browser' as const,
        groupId: HOST_GROUP,
        label: id,
        customLabel: null,
        color: null,
        sortOrder: i,
        createdAt: NOW + i
      }))
    },
    groupsByWorktree: {
      [WT]: [{ id: HOST_GROUP, worktreeId: WT, tabOrder: [...ids], activeTabId: ids[0] ?? null }]
    },
    browserTabsByWorktree: {
      [WT]: ids.map((id, i) => ({
        id,
        worktreeId: WT,
        url: `https://example.test/${id}`,
        title: id,
        loading: false,
        faviconUrl: null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        createdAt: NOW + i,
        pageIds: [`page-${id}`]
      }))
    },
    browserPagesByWorkspace: Object.fromEntries(
      ids.map((id, i) => [
        id,
        [
          {
            id: `page-${id}`,
            workspaceId: id,
            worktreeId: WT,
            url: `https://example.test/${id}`,
            title: id,
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: NOW + i,
            browserRuntimeEnvironmentId: null
          }
        ]
      ])
    )
  }
}

function serverLayoutWithKeptTab(
  id: string,
  clientHost: BrowserTabClientHost
): PublishedWorkspaceLayout {
  const browserTab: PublishedTab = {
    id,
    kind: 'browser',
    entityId: id,
    executionHostId: 'local',
    createdAt: NOW,
    customTitle: null,
    color: null
  }
  return {
    ...serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1'), browserTab]),
    browserTabs: [{ id, createdAt: NOW, pageIds: [`page-${id}`], clientHost }]
  }
}

beforeEach(() => {
  sent.length = 0
})

describe('desktop-only browser tab handover', () => {
  it('sends nothing for a tab the server keeps and sends a missing one on restart', async () => {
    const layout = serverLayoutWithKeptTab('br-kept', {
      browserHostClientId: OWN_HOST,
      pairedDeviceId: OWN_DEVICE,
      desktopOnly: true,
      savedAt: 8_640_000_000_000_000
    })

    const heldOnlyStore = createTestStore()
    heldOnlyStore.setState(desktopBrowserTabs(['br-kept']))
    const heldOnly = createServerEditorHandover({
      environmentId: ENV,
      getState: () => heldOnlyStore.getState(),
      pairedDeviceId: () => OWN_DEVICE,
      serverLayout: (key) => (key === WT ? layout : undefined),
      onAnswered: () => {}
    })
    expect(heldOnly.admits(WT)).toBe(true)
    expect(sent).toEqual([])

    const mixedStore = createTestStore()
    mixedStore.setState(desktopBrowserTabs(['br-kept', 'br-missing']))
    let answered = false
    const mixed = createServerEditorHandover({
      environmentId: ENV,
      getState: () => mixedStore.getState(),
      pairedDeviceId: () => OWN_DEVICE,
      serverLayout: (key) => (key === WT ? layout : undefined),
      onAnswered: () => {
        answered = true
      }
    })
    expect(mixed.admits(WT)).toBe(false)
    await vi.waitFor(() => expect(answered).toBe(true))
    expect(sent).toEqual([
      expect.objectContaining({
        type: 'openBrowserTab',
        workspace: WT,
        tabId: 'br-missing',
        browserTabId: 'br-missing',
        pageId: 'page-br-missing'
      })
    ])
    expect(mixed.admits(WT)).toBe(true)
  })

  it('offers dirty bytes and diff tabs closed elsewhere and recovers closed diff text', async () => {
    const store = createTestStore()
    const pdfId = `editor:${encodeURIComponent(WT)}:${ENV}:${encodeURIComponent('/srv/form.pdf')}`
    const droppedId = `editor:${encodeURIComponent(WT)}:${ENV}:${encodeURIComponent('/srv/drop.pdf')}`
    const dirtyDiffId = buildDiffEditorFileId(WT, 'unstaged', 'dirty.ts', ENV)
    const cleanDiffId = buildDiffEditorFileId(WT, 'unstaged', 'clean.ts', ENV)
    const tab = (
      id: string,
      entityId: string,
      contentType: 'editor' | 'diff',
      sortOrder: number
    ) => ({
      id,
      entityId,
      serverEntityId: entityId,
      worktreeId: WT,
      contentType,
      groupId: HOST_GROUP,
      label: id,
      customLabel: null,
      color: null,
      sortOrder,
      createdAt: NOW + sortOrder
    })
    store.setState({
      openFiles: [
        {
          id: pdfId,
          filePath: '/srv/form.pdf',
          relativePath: 'form.pdf',
          worktreeId: WT,
          language: 'plaintext',
          isDirty: true,
          mode: 'edit',
          runtimeEnvironmentId: ENV
        },
        {
          id: droppedId,
          filePath: '/srv/drop.pdf',
          relativePath: 'drop.pdf',
          worktreeId: WT,
          language: 'plaintext',
          isDirty: true,
          mode: 'edit',
          runtimeEnvironmentId: ENV
        },
        {
          id: dirtyDiffId,
          filePath: '/srv/dirty.ts',
          relativePath: 'dirty.ts',
          worktreeId: WT,
          language: 'typescript',
          isDirty: true,
          mode: 'diff',
          diffSource: 'unstaged',
          runtimeEnvironmentId: ENV
        },
        {
          id: cleanDiffId,
          filePath: '/srv/clean.ts',
          relativePath: 'clean.ts',
          worktreeId: WT,
          language: 'typescript',
          isDirty: false,
          mode: 'diff',
          diffSource: 'unstaged',
          runtimeEnvironmentId: ENV
        }
      ],
      editorDrafts: { [dirtyDiffId]: 'edited diff' },
      unifiedTabsByWorktree: {
        [WT]: [
          tab('t-pdf', pdfId, 'editor', 0),
          tab('t-drop', droppedId, 'editor', 1),
          tab('t-dirty-diff', dirtyDiffId, 'diff', 2),
          tab('t-clean-diff', cleanDiffId, 'diff', 3)
        ]
      },
      groupsByWorktree: {
        [WT]: [
          {
            id: HOST_GROUP,
            worktreeId: WT,
            tabOrder: ['t-pdf', 't-drop', 't-dirty-diff', 't-clean-diff'],
            activeTabId: 't-pdf'
          }
        ]
      }
    })
    markEditsDropped([droppedId])
    try {
      const empty = serverLayout([serverTerminalTab('host-tab-1', LEAF_ID, 'server-pty-1')])
      let answered = false
      const handover = createServerEditorHandover({
        environmentId: ENV,
        getState: () => store.getState(),
        serverLayout: (key) => (key === WT ? empty : undefined),
        onAnswered: () => {
          answered = true
        }
      })
      expect(handover.admits(WT)).toBe(false)
      await vi.waitFor(() => expect(answered).toBe(true))
      expect(sent).toMatchObject([
        { type: 'openEditorTab', tabId: 't-pdf', file: { relativePath: 'form.pdf' } },
        {
          type: 'openEditorTab',
          tabId: 't-dirty-diff',
          view: {
            view: { mode: 'diff', diffSource: 'unstaged' },
            file: { relativePath: 'dirty.ts' }
          }
        }
      ])
      const dirtyDiff = store.getState().openFiles.find((f) => f.id === dirtyDiffId)!
      const cleanDiff = store.getState().openFiles.find((f) => f.id === cleanDiffId)!
      expect(textOfClosedTab(store.getState(), dirtyDiff)).toBe('edited diff')
      expect(textOfClosedTab(store.getState(), cleanDiff)).toBeUndefined()
    } finally {
      unmarkDroppedEdits([droppedId])
    }
  })
})
