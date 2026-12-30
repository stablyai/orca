// Desktop-only tabs saved by an older server stay across startup, are marked once, and survive rollback.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserTabClientHost } from '#shared/browser/client-hosting/browser-tab-client-host'
import type { Store } from '../../../persistence/loading-store/store'
import {
  closeTrackedTopologyStores,
  emptyTerminalSessionProfile,
  FIXTURE_GIT_WORKTREE_ID as WT,
  openTopologyStore,
  reopenTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { dropUnhostedClientBrowserTabs } from './client-hosted-browser-tab-records'

vi.mock('../../../telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../ssh/config/ssh-config-parser', () => ({
  loadUserSshConfig: () => ({ hosts: [] }),
  sshConfigHostsToTargets: () => []
}))

const DAY_MS = 24 * 60 * 60 * 1000
const directories: string[] = []

afterEach(async () => {
  await closeTrackedTopologyStores()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function savedDesktopTabs(store: Store) {
  return (store.getWorkspaceSession().browserTabsByWorktree?.[WT] ?? []).map((tab) => ({
    id: tab.id,
    device: tab.clientHost?.pairedDeviceId ?? null,
    savedAt: tab.clientHost?.savedAt ?? null
  }))
}

async function openOldDesktopTab(store: Store, tabId: string, clientHost: BrowserTabClientHost) {
  const outcome = await store.applyLayoutCommand!({
    type: 'openBrowserTab',
    workspace: WT,
    tabId,
    browserTabId: tabId,
    pageId: `${tabId}-page`,
    clientHost: { ...clientHost, desktopOnly: true }
  })
  expect(outcome.ok).toBe(true)
}

describe('desktop-only browser tab retention', () => {
  it('keeps tabs saved by an older version, marks them once at server start, and survives rollback', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orca-desktop-tab-retention-'))
    directories.push(directory)
    const store = await openTopologyStore(directory, emptyTerminalSessionProfile())
    const now = 1_800_000_000_000

    await openOldDesktopTab(store, 'own-fresh', {
      browserHostClientId: 'host-a',
      pairedDeviceId: 'a',
      savedAt: now
    })
    await openOldDesktopTab(store, 'own-stale', {
      browserHostClientId: 'host-b',
      pairedDeviceId: 'b',
      savedAt: now - 30 * DAY_MS - 1
    })

    const restarted = await reopenTopologyStore(store, directory)
    const firstStart = new OrcaRuntimeService(restarted)
    dropUnhostedClientBrowserTabs(firstStart)
    await firstStart.parts.browser.serveBrowserTabs.closesSettled()

    const reloaded = await reopenTopologyStore(restarted, directory)
    const persisted = savedDesktopTabs(reloaded)
    expect(persisted).toEqual([
      { id: 'own-fresh', device: 'a', savedAt: 8_640_000_000_000_000 },
      { id: 'own-stale', device: 'b', savedAt: 8_640_000_000_000_000 }
    ])

    // Going back to an older server with a 30-day cutoff still keeps these tabs 35 days later.
    const afterRollbackNow = now + 35 * DAY_MS
    for (const tab of persisted) {
      expect(Number.isFinite(new Date(tab.savedAt!).getTime())).toBe(true)
      expect(afterRollbackNow - tab.savedAt!).toBeLessThanOrEqual(30 * DAY_MS)
    }

    const applySpy = vi.spyOn(reloaded, 'applyLayoutCommand')
    const secondStart = new OrcaRuntimeService(reloaded)
    dropUnhostedClientBrowserTabs(secondStart)
    await secondStart.parts.browser.serveBrowserTabs.closesSettled()
    expect(applySpy).not.toHaveBeenCalled()
  })
})
