import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import { wslMoveOrchestratorEventProps } from '../../../telemetry/wsl-move-orchestrator-telemetry'
import { wslMoveOutcomeProps } from '../../../telemetry/wsl-move-telemetry'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { listWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { WslMoveKeyCollisionError } from '../manifest-scope/wsl-move-canonical-form'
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
    tabsByWorktree: WslMoveSessionTabs['tabsByWorktree'] = {},
    exportError?: Error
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
        exportManifest: () => {
          if (exportError) {
            throw exportError
          }
          return {
            manifest,
            blockers: [],
            inFlightAutomationRunIds,
            chatCount: 0,
            workspaceIds: [],
            workspaceKeys: [],
            worktrees: [],
            automationsToReenable: []
          }
        }
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: journaling reads only plan and host.
      prepared as WslMovePrepared,
      'move-1',
      new Date('2026-10-13T00:00:00.000Z'),
      { buffers: new Map(), problems: [], dispose: () => {} },
      FOCUS
    )
  }

  // A later undo and the host-health row read who started the move from this record.
  it("journals the run's initiator with the move", async () => {
    const journaled = await journal()
    expect(journaled).toMatchObject({ migrationId: 'move-1', initiator: 'auto' })
    expect(listWslMoveCutovers(userDataPath)[0]?.initiator).toBe('auto')
  })

  // Read back from disk: the rewrite after commit moves this focus onto the host.
  it('journals the focus the pause cleared with the move', async () => {
    await journal()
    expect(listWslMoveCutovers(userDataPath)[0]?.focusBeforePause).toEqual(FOCUS)
  })

  // A run that started after the gate passed: the move waits for it rather than parking for good.
  it('waits on an automation run still in flight, journaling nothing', async () => {
    expect(await journal(['run-1'])).toEqual({
      outcome: 'refused',
      code: 'wsl_move_terminals_blocked',
      blockers: [{ kind: 'automation-running', ids: ['run-1'], actions: ['wait', 'skip-project'] }]
    })
    expect(listWslMoveCutovers(userDataPath)).toEqual([])
  })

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

  it.each([
    [
      new Error('orcad_migration_dormant_workspace_session_invalid:/home/me'),
      'saved_session_invalid'
    ],
    [new Error('wsl_move_manifest_not_planned'), 'source_changed'],
    [new Error('git_link_unreadable'), 'local_read_failed'],
    [new WslMoveKeyCollisionError('/home/me/wsl_move_in_flight', '/home/me/b'), 'key_collision'],
    [new Error('Bad saved state in /home/me/wsl_move_in_flight'), 'other']
  ])('reports why preparing failed with %o, without its text', async (error, reason) => {
    const result = await journal([], {}, error)
    if (!('outcome' in result)) {
      throw new Error('expected a refusal')
    }
    const record = {
      distro: 'Ubuntu',
      state: { kind: 'parked' as const, reason: 'export-incomplete' as const },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null
    }
    const rows = [
      wslMoveOutcomeProps(result, { phase: null, bytesTotal: 0, durationMs: 0 }),
      wslMoveOrchestratorEventProps('timer', record, result)
    ]
    for (const row of rows) {
      expect(row).toMatchObject({ refusal: 'export_incomplete', reset_reason: reason })
      expect(JSON.stringify(row)).not.toContain('/home/me')
    }
  })
})
