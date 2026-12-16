import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const tempDirs: string[] = []

afterEach(async () => {
  await closeTrackedTopologyStores()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function createHeadlessRuntime() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-headless-browser-close-'))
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
  Object.assign(runtime, {
    resolveRuntimeFileTarget: vi.fn(async () => ({
      worktree: { id: wt, path: dir, repoId: repo.id },
      executionHostId: LOCAL_EXECUTION_HOST_ID
    }))
  })
  await runtime.syncWindowGraph(HEADLESS_RUNTIME_WINDOW_ID, { tabs: [], leaves: [] })
  return { store, runtime, wt }
}

describe('closing persisted headless browser tabs when backend is unavailable (#70846)', () => {
  it('removes both unifiedTabs and browserTabsByWorktree for a stale server browser tab omitted from session.tabs', async () => {
    const { store, runtime, wt } = await createHeadlessRuntime()

    const opened = await runtime.applyLayoutCommand({
      type: 'openBrowserTab',
      workspace: wt,
      tabId: 'tab-stale-1',
      browserTabId: 'browser-stale-1',
      pageId: 'page-stale-1'
    })
    expect(opened.ok).toBe(true)

    const openedDesktopOnly = await runtime.applyLayoutCommand({
      type: 'openBrowserTab',
      workspace: wt,
      tabId: 'tab-desktop-only',
      browserTabId: 'browser-desktop-only',
      pageId: 'page-desktop-only',
      clientHost: {
        browserHostClientId: 'old-desktop-client',
        pairedDeviceId: 'paired-1',
        desktopOnly: true,
        savedAt: 1
      }
    })
    expect(openedDesktopOnly.ok).toBe(true)

    expect(
      (store.getWorkspaceSession().browserTabsByWorktree?.[wt] ?? []).map((tab) => tab.id)
    ).toEqual(['browser-stale-1', 'browser-desktop-only'])

    // Without a browser backend, session.tabs omits persisted browser tabs, yet user close must retire them permanently.
    expect(
      await runtime.closeMobileSessionTab(`id:${wt}`, 'tab-stale-1', {
        reason: 'user',
        person: 'owner'
      })
    ).toMatchObject({
      closed: true
    })
    expect(
      await runtime.closeMobileSessionTab(`id:${wt}`, 'tab-desktop-only', {
        reason: 'user',
        person: 'owner'
      })
    ).toMatchObject({ closed: true })

    const after = store.getWorkspaceSession()
    expect(after.browserTabsByWorktree?.[wt] ?? []).toEqual([])
    expect((after.unifiedTabs?.[wt] ?? []).filter((tab) => tab.contentType === 'browser')).toEqual(
      []
    )
    expect(after.browserPagesByWorkspace?.['browser-stale-1']).toBeUndefined()
    expect(after.browserPagesByWorkspace?.['browser-desktop-only']).toBeUndefined()

    // Genuinely missing tabs still fail closed with tab_not_found.
    await expect(
      runtime.closeMobileSessionTab(`id:${wt}`, 'nonexistent-tab', {
        reason: 'user',
        person: 'owner'
      })
    ).rejects.toThrow('tab_not_found')
  })

  it('honors pin guard unless forced when closing a persisted headless browser tab', async () => {
    const { store, runtime, wt } = await createHeadlessRuntime()

    await runtime.applyLayoutCommand({
      type: 'openBrowserTab',
      workspace: wt,
      tabId: 'tab-pinned-browser',
      browserTabId: 'browser-pinned',
      pageId: 'page-pinned'
    })
    await runtime.applyLayoutCommand({
      type: 'setTabProps',
      workspace: wt,
      tabId: 'tab-pinned-browser',
      isPinned: true
    })

    await expect(
      runtime.closeMobileSessionTab(`id:${wt}`, 'tab-pinned-browser', {
        reason: 'user',
        person: 'owner'
      })
    ).rejects.toThrow('tab_pinned')
    expect(
      (store.getWorkspaceSession().browserTabsByWorktree?.[wt] ?? []).map((tab) => tab.id)
    ).toEqual(['browser-pinned'])

    expect(
      await runtime.closeMobileSessionTab(`id:${wt}`, 'tab-pinned-browser', {
        reason: 'user',
        person: 'owner',
        force: true
      })
    ).toMatchObject({ closed: true })
    expect(store.getWorkspaceSession().browserTabsByWorktree?.[wt] ?? []).toEqual([])
  })
})
