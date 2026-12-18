// A moved project's workspace keeps its headless rebuild once its retained row is gone.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  MOVED_REPO_WORKTREE_ID,
  seedRecordedWslMove
} from '../../../persistence/__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  closeTrackedTopologyStores,
  openTopologyStore
} from '../../../persistence/terminal-topology/testing/terminal-topology-profile-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

function sessionWithChatGroup(): WorkspaceSessionState {
  return {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree: {},
    terminalLayoutsByTabId: {},
    tabGroups: {
      [MOVED_REPO_WORKTREE_ID]: [
        {
          id: 'group-1',
          worktreeId: MOVED_REPO_WORKTREE_ID,
          activeTabId: 'chat-1',
          tabOrder: ['chat-1']
        }
      ]
    }
  }
}

it('rebuilds a moved workspace from the record when its retained row is gone', async () => {
  const seeded = await seedRecordedWslMove()
  cleanups.push(seeded.cleanup)
  const dir = mkdtempSync(join(tmpdir(), 'orca-moved-hydration-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  cleanups.push(closeTrackedTopologyStores)
  const runtime = new OrcaRuntimeService(await openTopologyStore(dir))

  runtime.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(undefined, {
    workspaceSession: sessionWithChatGroup()
  })

  expect(runtime.mobileSessionTabsByWorktree.get(MOVED_REPO_WORKTREE_ID)?.tabGroups).toEqual([
    expect.objectContaining({ id: 'group-1' })
  ])
})
