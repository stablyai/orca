// A paired desktop host whose local window has not mounted a workspace answers session_tab_not_found
// for editor tabs created via openEditorTab (#72360); main must retire the saved layout tab while
// still refusing unsaved drafts unless forced (#71253) and honoring live host-window cancellations.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SESSION_TAB_CLOSE_CANCELED_ERROR,
  SESSION_TAB_NOT_FOUND_ERROR
} from '../../../../shared/workspace-layout/client-views/session-tab-close'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import { OrcaRuntimeService } from '../../orca-runtime'
import { HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR } from '../../session-tabs/restoration/headless-editor-tabs'

const HOST_WINDOW_ID = 1

describe('closing an editor tab on a desktop host whose window has not mounted it (#72360)', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await closeTrackedTopologyStores()
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  async function createHostRuntime(
    closeSessionTab: NonNullable<RuntimeNotifier['closeSessionTab']>
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-host-editor-close-'))
    tempDirs.push(dir)
    const store = await openTopologyStore(dir)
    const repo = {
      id: 'repo-1',
      path: dir,
      displayName: 'repo',
      badgeColor: 'blue',
      addedAt: 1,
      kind: 'folder' as const
    }
    store.addRepo(repo)
    const wt = `${repo.id}::${dir}`
    const runtime = new OrcaRuntimeService(store)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeMobileSessionTab calls only closeSessionTab on notifier for editor rows.
    runtime.setNotifier({ closeSessionTab } as RuntimeNotifier)
    await runtime.syncWindowGraph(HOST_WINDOW_ID, { tabs: [], leaves: [] })
    return { dir, store, wt, runtime }
  }

  it('removes an unmounted markdown tab from unifiedTabs and openFilesByWorktree when the host window answers session_tab_not_found', async () => {
    const closeSessionTab = vi.fn(async () => {
      throw new Error(SESSION_TAB_NOT_FOUND_ERROR)
    })
    const { dir, store, wt, runtime } = await createHostRuntime(closeSessionTab)
    const filePath = join(dir, 'NOTES.md')

    const opened = await runtime.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: wt,
      tabId: 'tab-md-1',
      contentType: 'editor',
      file: { filePath, relativePath: 'NOTES.md', language: 'markdown' }
    })
    expect(opened).toMatchObject({ ok: true, result: { tabId: 'tab-md-1' } })

    await expect
      .poll(async () => (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs.map((t) => t.id))
      .toEqual(['tab-md-1'])

    const closed = await runtime.closeMobileSessionTab(`id:${wt}`, 'tab-md-1', {
      reason: 'user',
      person: 'owner'
    })
    expect(closeSessionTab).toHaveBeenCalledWith('tab-md-1', wt)
    expect(closed).toMatchObject({ closed: true, retirementConfirmed: true })

    await expect
      .poll(async () => (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs)
      .toEqual([])
    const saved = store.getWorkspaceSession()
    expect(saved.unifiedTabs?.[wt] ?? []).toEqual([])
    expect(saved.openFilesByWorktree?.[wt] ?? []).toEqual([])

    const reopened = await runtime.reopenClosedSessionTab(`id:${wt}`, { person: 'owner' })
    expect(reopened).toMatchObject({ reopened: true })
  })

  it('refuses closing an unmounted dirty markdown tab with editor_tab_has_unsaved_draft unless force is set, and honors live host-window cancellations', async () => {
    let windowError = SESSION_TAB_NOT_FOUND_ERROR
    const closeSessionTab = vi.fn(async () => {
      throw new Error(windowError)
    })
    const { dir, store, wt, runtime } = await createHostRuntime(closeSessionTab)
    const filePath = join(dir, 'DRAFT.md')

    await runtime.applyLayoutCommand({
      type: 'openEditorTab',
      workspace: wt,
      tabId: 'tab-dirty-md',
      contentType: 'editor',
      file: { filePath, relativePath: 'DRAFT.md', language: 'markdown' }
    })
    const session = store.getWorkspaceSession()
    store.setWorkspaceSession({
      ...session,
      openFilesByWorktree: {
        ...session.openFilesByWorktree,
        [wt]: (session.openFilesByWorktree?.[wt] ?? []).map((entry) =>
          entry.filePath === filePath ? { ...entry, dirtyDraftContent: '# Unsaved draft' } : entry
        )
      }
    })

    await expect
      .poll(
        async () => (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs[0]?.type === 'markdown'
      )
      .toBe(true)

    // 1. Live host-window cancellation (e.g. pinned confirmation canceled) must never fall back to main layout removal.
    windowError = SESSION_TAB_CLOSE_CANCELED_ERROR
    await expect(
      runtime.closeMobileSessionTab(`id:${wt}`, 'tab-dirty-md', {
        reason: 'user',
        person: 'owner',
        force: true
      })
    ).rejects.toThrow(SESSION_TAB_CLOSE_CANCELED_ERROR)
    expect(store.getWorkspaceSession().unifiedTabs?.[wt]?.map((t) => t.id)).toEqual([
      'tab-dirty-md'
    ])

    // 2. Unmounted dirty tab (host window answers session_tab_not_found) refuses without force, preserving the draft.
    windowError = SESSION_TAB_NOT_FOUND_ERROR
    await expect(
      runtime.closeMobileSessionTab(`id:${wt}`, 'tab-dirty-md', {
        reason: 'user',
        person: 'owner'
      })
    ).rejects.toThrow(HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR)
    expect(store.getWorkspaceSession().unifiedTabs?.[wt]?.map((t) => t.id)).toEqual([
      'tab-dirty-md'
    ])
    expect(store.getWorkspaceSession().openFilesByWorktree?.[wt]?.[0]?.dirtyDraftContent).toBe(
      '# Unsaved draft'
    )

    // 3. Confirmed discard (force: true, #71253) retires the unmounted dirty tab from both lists.
    const forced = await runtime.closeMobileSessionTab(`id:${wt}`, 'tab-dirty-md', {
      reason: 'user',
      person: 'owner',
      force: true
    })
    expect(forced).toMatchObject({ closed: true, retirementConfirmed: true })
    await expect
      .poll(async () => (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs)
      .toEqual([])
    expect(store.getWorkspaceSession().unifiedTabs?.[wt] ?? []).toEqual([])
    expect(store.getWorkspaceSession().openFilesByWorktree?.[wt] ?? []).toEqual([])
  })
})
