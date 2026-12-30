import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { getDefaultWorkspaceSession } from '../../../shared/orca-profiles/constants'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import { wt } from '../../../shared/window-ownership/window-ownership.test-fixture'
import { wslMoveCutoverFixture } from '../../persistence/__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../persistence/__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { WSL_MOVER_DISTRO } from '../../persistence/__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { loadWslMoveFence } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { projectWindowSessionForRead } from './window-view/window-view-session-read-projection'
import { WindowOwnershipService } from './window-ownership'
import { createNoopWindowOwnershipPorts } from './window-ownership-validation'

const HOST = `runtime:wsl%3A${WSL_MOVER_DISTRO.toLowerCase()}` as const
const KEY = 'folder:folder-1'
let userDataPath: string

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'moved-folder-window-'))
  seedWslMoveCutover(
    userDataPath,
    wslMoveCutoverFixture(
      'move-1',
      'retained',
      {},
      { repoIds: [], folderWorkspaceIds: ['folder-1'] }
    )
  )
  loadWslMoveFence(userDataPath)
})
afterEach(() => {
  loadWslMoveFence(mkdtempSync(join(tmpdir(), 'moved-folder-window-empty-')))
  rmSync(userDataPath, { recursive: true, force: true })
})

it('gives a moved folder’s chats on this computer to the window that has the folder', async () => {
  const live = new Set([MAIN_WINDOW_KEY])
  const ports = createNoopWindowOwnershipPorts()
  const ownership = new WindowOwnershipService({
    ...ports,
    windows: {
      ...ports.windows,
      isLive: (key) => live.has(key),
      isReady: (key) => live.has(key),
      openWindow: ({ windowKey }) => Boolean(live.add(windowKey)),
      closeWindow: (key) => void live.delete(key),
      waitUntilReady: async () => true,
      requestRelease: async (_key, { transferId }) => ({ transferId, heldInput: {} }),
      listRegisteredWindowKeys: () => [...live]
    },
    catalog: {
      ...ports.catalog,
      getMembershipInput: () => ({ rows: [wt(KEY, 'folder-group:g', { hostId: HOST })] })
    }
  })
  const saved: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    unifiedTabs: {
      [KEY]: [
        {
          id: 'tab-kept',
          entityId: 'kept',
          groupId: 'group-1',
          worktreeId: KEY,
          contentType: 'agent-session',
          label: 'Claude Chat',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 0
        }
      ]
    }
  }
  const chatsReadBy = (windowKey: string): string[] =>
    (
      projectWindowSessionForRead(
        saved,
        'local',
        windowKey,
        ownership.ownerOf,
        ownership.hasSecondaryClaims(),
        undefined,
        ownership.shareOf,
        new Set([KEY])
      ).unifiedTabs?.[KEY] ?? []
    ).map(({ id }) => id)

  expect(chatsReadBy(MAIN_WINDOW_KEY)).toEqual(['tab-kept'])
  const claimed = await ownership.claim(
    { kind: 'workspace', hostId: HOST, workspaceKey: KEY },
    'new-window',
    { cause: 'user' }
  )
  if (!claimed.ok) {
    throw new Error('the folder did not move to a new window')
  }
  expect([chatsReadBy(claimed.windowKey), chatsReadBy(MAIN_WINDOW_KEY)]).toEqual([['tab-kept'], []])
  await ownership.release(claimed.windowKey)
  expect(chatsReadBy(MAIN_WINDOW_KEY)).toEqual(['tab-kept'])
})
