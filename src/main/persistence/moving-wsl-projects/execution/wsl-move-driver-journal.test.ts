import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { journalSleptWslMove } from './wsl-move-driver-journal'
import type { WslMoveSessionTabs } from '../manifest-scope/wsl-move-drive-workspaces'
import type { WslMovePrepared } from './wsl-move-driver-plan'

let userDataPath: string
beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-driver-journal-'))
})
afterEach(() => {
  resetWslMoveDesktopRewriteStoresForTests()
  rmSync(userDataPath, { recursive: true, force: true })
})

const FOCUS = {
  activeWorktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p',
  activeWorkspaceKey: null,
  activeWorkspaceExecutionHostId: 'local' as const
}

describe('journalSleptWslMove', () => {
  const journal = (
    inFlightAutomationRunIds: string[] = [],
    tabsByWorktree: WslMoveSessionTabs['tabsByWorktree'] = {}
  ) => {
    const { manifest } = wslMoveCutoverFixture('move-1')
    const prepared: Pick<WslMovePrepared, 'plan' | 'host'> = {
      plan: {
        distro: 'Ubuntu',
        journalKey: wslMoveJournalKey('Ubuntu'),
        generation: 1,
        repoIds: ['repo-1'],
        folderWorkspaceIds: [],
        changed: [],
        removed: [],
        heldByHost: [],
        refused: []
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journaling reads only the host's id and name.
      host: { environmentId: 'wsl:Ubuntu', name: 'Ubuntu' } as WslMovePrepared['host']
    }
    return journalSleptWslMove(
      {
        userDataPath,
        initiator: 'auto',
        readCatalog: () => ({
          repos: [],
          folderWorkspaces: [],
          projectGroups: [],
          savedTabs: { tabsByWorktree }
        }),
        exportManifest: () => ({
          manifest,
          blockers: [],
          inFlightAutomationRunIds,
          chatCount: 0,
          workspaceIds: [],
          workspaceKeys: [],
          worktrees: [],
          automationsToReenable: []
        })
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journaling reads only plan and host.
      prepared as WslMovePrepared,
      'move-1',
      new Date('2026-10-13T00:00:00.000Z'),
      { buffers: new Map(), problems: [], dispose: () => {} },
      FOCUS
    )
  }

  it('journals nothing when a terminal opened outside the distro since the plan', async () => {
    const worktreeId = 'repo-1::C:\\trees\\wt'
    const opened = {
      id: 'terminal',
      ptyId: null,
      worktreeId,
      title: 'Terminal',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    }
    expect(await journal([], { [worktreeId]: [opened] })).toEqual({
      outcome: 'refused',
      code: 'wsl_move_scope_changed'
    })
    expect(listWslMoveCutovers(userDataPath)).toEqual([])
  })
})
