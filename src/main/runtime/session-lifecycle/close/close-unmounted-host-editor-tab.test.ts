// Host tabs their window does not hold: editor tabs (markdown, media, deleted files) must retire from saved layout on
// session_tab_not_found / renderer_unavailable (#72360) while preserving unsaved drafts (#71253),
// live host-window refusals, and atomic last-view protection under concurrent split-view closes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished } from 'vitest'
import { browserPageNote } from '#shared/browser/annotations/browser-page-note.test-fixture'
import {
  SESSION_TAB_CLOSE_CANCELED_ERROR,
  SESSION_TAB_CLOSE_PINNED_ERROR,
  SESSION_TAB_NOT_FOUND_ERROR
} from '#shared/workspace-layout/client-views/session-tab-close'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { quietRuntimeNotifier } from '../../client/events/runtime-notifier.test-fixture'
import {
  getRuntimeDesktopSurface,
  setRuntimeDesktopSurface
} from '../../construction/runtime-desktop-surface'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { SESSION_TAB_CLOSE_METHODS } from '../../rpc/methods/session-tabs/session-tab-close-methods'
import { HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR } from '../../session-tabs/restoration/headless-editor-tabs'

const HOST_WINDOW_ID = 1

describe('closing unmounted host editor tabs (#72360)', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await closeTrackedTopologyStores()
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  async function createHostRuntime(closeSessionTab: RuntimeNotifier['closeSessionTab']) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-host-editor-close-'))
    tempDirs.push(dir)
    const store = await openTopologyStore(dir)
    const repo = {
      id: 'repo-1',
      path: dir,
      displayName: 'home',
      badgeColor: 'blue',
      addedAt: 1,
      kind: 'folder' as const
    }
    store.addRepo(repo)
    const wt = `${repo.id}::${dir}`
    const runtime = new OrcaRuntimeService(store)
    runtime.parts.window.setNotifier(quietRuntimeNotifier({ closeSessionTab }))
    await runtime.parts.graph.syncWindowGraph(HOST_WINDOW_ID, { tabs: [], leaves: [] })
    return { dir, store, wt, runtime }
  }

  it('carries only pin consent from the wire to the window that shows a pinned chat', async () => {
    const tabId = 'agent-session:session-alpha'
    const { runtime, wt } = await createHostRuntime((_id, _workspace, options) => {
      expect(options?.force).toBeUndefined()
      if (!options?.pinConfirmed) {
        throw new Error(SESSION_TAB_CLOSE_PINNED_ERROR)
      }
    })
    runtime.parts.tabs.publishSessionTabs(wt, {
      worktree: wt,
      publicationEpoch: 'published',
      snapshotVersion: 1,
      activeGroupId: null,
      activeTabId: tabId,
      activeTabType: 'agent-session',
      tabs: [
        {
          type: 'agent-session',
          sessionId: 'session-alpha',
          id: tabId,
          title: 'Pinned chat',
          isPinned: true,
          agent: 'claude',
          isActive: true
        }
      ]
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: SESSION_TAB_CLOSE_METHODS })
    const close = (pinConfirmed?: true) =>
      dispatcher.dispatch({
        id: 'close',
        authToken: 'test',
        method: 'session.tabs.close',
        params: { worktree: `id:${wt}`, tabId, reason: 'user', pinConfirmed }
      })

    await expect(close()).resolves.toMatchObject({
      ok: false,
      error: { message: 'session_tab_close_pinned' }
    })
    await expect(close(true)).resolves.toMatchObject({ ok: true, result: { closed: true } })
  })

  it('protects unsaved drafts and live cancellations while allowing preview, concurrent split-view, and forced closes', async () => {
    let windowError = SESSION_TAB_NOT_FOUND_ERROR
    const closeSessionTab = async () => {
      throw new Error(windowError)
    }
    const { dir, store, wt, runtime } = await createHostRuntime(closeSessionTab)
    const filePath = join(dir, 'DRAFT.md')

    await runtime.parts.layout.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: wt,
      tabId: 'tab-dirty-1',
      contentType: 'editor',
      file: { filePath, relativePath: 'DRAFT.md', language: 'markdown' }
    })
    const groupId = store.getWorkspaceSession().tabGroups?.[wt]?.[0]?.id
    expect(groupId).toBeTruthy()
    const split = await runtime.parts.layout.applyLayoutCommand({
      type: 'createEmptyGroup',
      workspace: wt,
      groupId: 'group-split',
      split: { besideGroupId: groupId!, direction: 'right' }
    })
    expect(split.ok).toBe(true)
    await runtime.parts.layout.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: wt,
      tabId: 'tab-dirty-split',
      groupId: 'group-split',
      contentType: 'editor',
      file: { filePath, relativePath: 'DRAFT.md', language: 'markdown' }
    })
    await runtime.parts.layout.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: wt,
      tabId: 'tab-preview',
      fileId: `markdown-preview::${filePath}`,
      contentType: 'editor',
      view: {
        view: { mode: 'markdown-preview', markdownPreviewSourceFileId: filePath },
        file: { worktreeId: wt, filePath, relativePath: 'DRAFT.md', language: 'markdown' }
      }
    })

    const session = store.getWorkspaceSession()
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...session,
      openFilesByWorktree: {
        ...session.openFilesByWorktree,
        [wt]: (session.openFilesByWorktree?.[wt] ?? []).map((entry) =>
          entry.filePath === filePath ? { ...entry, dirtyDraftContent: '# Unsaved draft' } : entry
        )
      }
    })

    await expect
      .poll(async () =>
        (await runtime.parts.tabs.listMobileSessionTabs(`id:${wt}`)).tabs.map((t) => t.id)
      )
      .toEqual(['tab-dirty-1', 'tab-preview', 'tab-dirty-split'])

    // Live host-window cancellation must never fall back to main layout removal.
    windowError = SESSION_TAB_CLOSE_CANCELED_ERROR
    await expect(
      runtime.parts.tabClose.closeMobileSessionTab(`id:${wt}`, 'tab-dirty-1', {
        reason: 'user',
        person: 'owner',
        force: true
      })
    ).rejects.toThrow(SESSION_TAB_CLOSE_CANCELED_ERROR)

    windowError = SESSION_TAB_NOT_FOUND_ERROR

    // Closing a markdown preview must not be blocked by the source draft.
    await expect(
      runtime.parts.tabClose.closeMobileSessionTab(`id:${wt}`, 'tab-preview', {
        reason: 'user',
        person: 'owner'
      })
    ).resolves.toMatchObject({ closed: true, retirementConfirmed: true })

    // Concurrent unforced closes of both split views must close only one and keep the draft on the survivor.
    const concurrent = await Promise.allSettled([
      runtime.parts.tabClose.closeMobileSessionTab(`id:${wt}`, 'tab-dirty-1', {
        reason: 'user',
        person: 'owner'
      }),
      runtime.parts.tabClose.closeMobileSessionTab(`id:${wt}`, 'tab-dirty-split', {
        reason: 'user',
        person: 'owner'
      })
    ])
    const fulfilled = concurrent.filter((r) => r.status === 'fulfilled')
    const rejected = concurrent.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect(rejected[0]?.reason).toMatchObject({
      message: HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR
    })

    const remainingTabs = store.getWorkspaceSession().unifiedTabs?.[wt] ?? []
    expect(remainingTabs).toHaveLength(1)
    expect(store.getWorkspaceSession().openFilesByWorktree?.[wt]?.[0]?.dirtyDraftContent).toBe(
      '# Unsaved draft'
    )

    // Confirmed discard (force: true) retires the surviving dirty view.
    await expect(
      runtime.parts.tabClose.closeMobileSessionTab(`id:${wt}`, remainingTabs[0]!.id, {
        reason: 'user',
        person: 'owner',
        force: true
      })
    ).resolves.toMatchObject({ closed: true, retirementConfirmed: true })
    await expect
      .poll(async () => (await runtime.parts.tabs.listMobileSessionTabs(`id:${wt}`)).tabs)
      .toEqual([])
    expect(store.getWorkspaceSession().unifiedTabs?.[wt] ?? []).toEqual([])
    expect(store.getWorkspaceSession().openFilesByWorktree?.[wt] ?? []).toEqual([])
  })

  it('closes a browser tab its window does not hold, keeping pinned tabs and unsent notes', async () => {
    const { store, wt, runtime } = await createHostRuntime(async () => {
      throw new Error(SESSION_TAB_NOT_FOUND_ERROR)
    })
    const surface = getRuntimeDesktopSurface()
    setRuntimeDesktopSurface({ ...surface, hasWindow: (id) => id === HOST_WINDOW_ID })
    onTestFinished(() => setRuntimeDesktopSurface(null))
    for (const name of ['plain', 'pinned', 'notes']) {
      await runtime.parts.layout.applyLayoutCommand({
        type: 'openBrowserTab',
        workspace: wt,
        tabId: `tab-${name}`,
        browserTabId: `browser-${name}`
      })
    }
    const session = store.getWorkspaceSession()
    await runtime.parts.layout.applyLayoutCommand({
      type: 'moveTab',
      workspace: wt,
      tabId: 'tab-pinned',
      toGroupId: session.tabGroups![wt]![0]!.id,
      index: 0,
      isPinned: true
    })
    store.parts.sessionSnapshots.setWorkspaceSession({
      ...store.getWorkspaceSession(),
      browserPagesByWorkspace: {
        'browser-notes': [
          {
            id: 'page-notes',
            workspaceId: 'browser-notes',
            worktreeId: wt,
            url: 'https://example.com',
            title: 'Notes',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            annotations: [browserPageNote('page-notes', 'unsent')]
          }
        ]
      }
    })
    const close = (tabId: string, consent?: { force?: true; pinConfirmed?: true }) =>
      runtime.parts.tabClose.closeMobileSessionTab(`id:${wt}`, tabId, {
        reason: 'user',
        person: 'owner',
        ...consent
      })
    const saved = () => (store.getWorkspaceSession().unifiedTabs?.[wt] ?? []).map((tab) => tab.id)

    await expect(close('tab-plain')).resolves.toMatchObject({ closed: true })
    await expect(close('tab-pinned')).rejects.toThrow('tab_pinned')
    await expect(close('tab-notes', { force: true })).rejects.toThrow(SESSION_TAB_NOT_FOUND_ERROR)
    expect(saved()).toEqual(['tab-pinned', 'tab-notes'])
    await expect(close('tab-pinned', { pinConfirmed: true })).resolves.toMatchObject({
      closed: true
    })
    const rows = runtime.parts.tabs.mobileSessionTabsByWorktree.get(wt)
    expect(rows?.tabs.map((tab) => tab.id)).toEqual(['tab-notes'])
  })
})
