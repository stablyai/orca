// A headless workspace that never held a terminal drops out of main's layout when its sole diff closes; its row must go too.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { HEADLESS_RUNTIME_WINDOW_ID } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

it.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)(
  'empties held rows when a headless workspace closes its sole diff tab',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sole-diff-close-'))
    try {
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

      await runtime.openMobileDiff(`id:${wt}`, 'README.md', true, 'caller', 'OLD.md')
      await expect
        .poll(async () => (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs.length)
        .toBe(1)

      const [{ id: diffTabId }] = (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs
      const closeRes = await runtime.closeMobileSessionTab(`id:${wt}`, diffTabId, {
        reason: 'user',
        person: 'owner'
      })
      expect(closeRes).toMatchObject({ closed: true })

      await expect
        .poll(async () => (await runtime.listMobileSessionTabs(`id:${wt}`)).tabs)
        .toEqual([])
    } finally {
      await closeTrackedTopologyStores()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)
