// Unmounted host editor tabs (markdown, media, deleted files) must retire from saved layout on
// session_tab_not_found / renderer_unavailable (#72360) while preserving unsaved drafts (#71253),
// live host-window refusals, and atomic last-view protection under concurrent split-view closes.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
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

  async function createHostRuntime(
    closeSessionTab?: NonNullable<RuntimeNotifier['closeSessionTab']>
  ) {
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
    if (closeSessionTab) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the window only handles closeSessionTab in these tests.
      runtime.parts.window.setNotifier({ closeSessionTab } as RuntimeNotifier)
    }
    await runtime.parts.graph.syncWindowGraph(HOST_WINDOW_ID, { tabs: [], leaves: [] })
    return { dir, store, wt, runtime }
  }

  it.each(['accepted', 'missing tab', 'no notifier'])(
    'keeps the pinned chat until consent when the window result is %s',
    async (mode) => {
      const tabId = 'agent-session:session-alpha'
      const { runtime, wt } = await createHostRuntime(
        mode === 'no notifier'
          ? undefined
          : (_id, _workspace, options) => {
              if (mode === 'missing tab') {
                throw new Error(SESSION_TAB_NOT_FOUND_ERROR)
              }
              if (!options?.pinConfirmed) {
                throw new Error(SESSION_TAB_CLOSE_PINNED_ERROR)
              }
              expect(options.force).toBeUndefined()
            }
      )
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
      const getTabIds = async () =>
        (await runtime.parts.tabs.listMobileSessionTabs(`id:${wt}`)).tabs.map((tab) => tab.id)

      await expect(close()).resolves.toMatchObject({
        ok: false,
        error: { message: 'session_tab_close_pinned' }
      })
      expect(await getTabIds()).toEqual([tabId])
      await expect(close(true)).resolves.toMatchObject({ ok: true, result: { closed: true } })
      expect(await getTabIds()).toEqual([])
    }
  )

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

    const tabId = remainingTabs[0]!.id
    await runtime.parts.layout.applyLayoutCommand({
      type: 'setTabProps',
      workspace: wt,
      tabId,
      isPinned: true
    })
    const dispatcher = new RpcDispatcher({ runtime, methods: SESSION_TAB_CLOSE_METHODS })
    const close = (params: { force?: true; pinConfirmed: boolean }) =>
      dispatcher.dispatch({
        id: 'close-dirty',
        authToken: 'test',
        method: 'session.tabs.close',
        params: { worktree: `id:${wt}`, tabId, reason: 'user', ...params }
      })
    await expect(close({ force: true, pinConfirmed: false })).resolves.toMatchObject({
      ok: false,
      error: { message: 'session_tab_close_pinned' }
    })
    await expect(close({ pinConfirmed: true })).resolves.toMatchObject({
      ok: false,
      error: { message: 'editor_tab_has_unsaved_draft' }
    })
    expect(store.getWorkspaceSession().openFilesByWorktree?.[wt]?.[0]?.dirtyDraftContent).toBe(
      '# Unsaved draft'
    )
    await expect(close({ force: true, pinConfirmed: true })).resolves.toMatchObject({
      ok: true,
      result: { closed: true, retirementConfirmed: true }
    })
    await expect
      .poll(async () => (await runtime.parts.tabs.listMobileSessionTabs(`id:${wt}`)).tabs)
      .toEqual([])
    expect(store.getWorkspaceSession().unifiedTabs?.[wt] ?? []).toEqual([])
    expect(store.getWorkspaceSession().openFilesByWorktree?.[wt] ?? []).toEqual([])
  })
})
