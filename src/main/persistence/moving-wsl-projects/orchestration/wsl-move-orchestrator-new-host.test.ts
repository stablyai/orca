import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { repo, wslMoverPaths } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { listWslMoveCutoverChain } from '../cutover-recovery/wsl-move-cutover-journal'
import { releaseWslMovesForNewHost } from '../cutover-recovery/wsl-move-new-host-release'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { planWslMove, type WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
const NEW_GUID = 'new-guid'

describe('R38 Move to a replaced distro’s host, through the real plan', () => {
  let userDataPath: string
  const running: WslMoveOrchestrator[] = []
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-new-host-'))
    seedWslMoveCutover(userDataPath, wslMoveCutoverFixture('m0', 'retained'))
  })
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
  })

  const chain = () => listWslMoveCutoverChain(userDataPath, wslMoveJournalKey('Ubuntu'))

  /** A done Ubuntu the user answered "Don't ask again" for, whose distro now has a new GUID. */
  function start(holding: WslMoveHostHolding): { ports: Fake; orchestrator: WslMoveOrchestrator } {
    const state = {
      repos: [repo('repo-1', wslMoverPaths('source').at('/home/dev/repo-1'))],
      folderWorkspaces: [],
      projectGroups: []
    }
    const record: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'done', migrationId: 'm0' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: { choice: 'not-asked' }
    }
    const ports = fakePorts({
      load: () => ({
        kind: 'readable',
        records: new Map([[wslMoveJournalKey('Ubuntu'), record]]),
        unknownKeys: new Set()
      }),
      finishedMove: (distro) => {
        const move = listWslMoveCutoverChain(userDataPath, wslMoveJournalKey(distro)).findLast(
          (cutover) => WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM
        )
        return move ? { migrationId: move.migrationId, distroGuid: 'old-guid' } : null
      },
      // The registry now lists Ubuntu under NEW_GUID only.
      checkMovedDistro: vi.fn(async (_distro, move) =>
        move.distroGuid === NEW_GUID ? 'present' : 'replaced'
      ),
      releaseForNewHost: (distro) =>
        releaseWslMovesForNewHost(userDataPath, distro, {
          readHost: async () => ({ holding, distroGuid: NEW_GUID }),
          reloadWindow: async () => {}
        }),
      preview: vi.fn(async (distro: string) => {
        const planned = planWslMove(userDataPath, state, distro, holding)
        return planned.outcome === 'ready'
          ? ready(distro)
          : { outcome: 'refused' as const, code: planned.code }
      })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return { ports, orchestrator }
  }

  it('re-takes the projects the new host lacks, keeping the answer until the move starts', async () => {
    const { ports, orchestrator } = start({
      repoIds: [],
      folderWorkspaceIds: [],
      highestGeneration: 0
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    expect(ports.preview).not.toHaveBeenCalled()

    await orchestrator.userAction('Ubuntu', 'retry')
    expect(orchestrator.list()[0]?.answer).toEqual({ choice: 'not-asked' })
    await orchestrator.whenIdle()
    expect(chain()).toEqual([])
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(orchestrator.list()[0]?.answer).toBeNull()
  })

  it('moves nothing and stops offering once the new host already holds every project', async () => {
    const { ports, orchestrator } = start({
      repoIds: ['repo-1'],
      folderWorkspaceIds: [],
      highestGeneration: 1
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
    expect(ports.start).not.toHaveBeenCalled()
    expect(chain()).toHaveLength(1)
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'done', migrationId: 'm0' },
      answer: { choice: 'not-asked' },
      acceptedDistro: { migrationId: 'm0', distroGuid: NEW_GUID }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })
})
