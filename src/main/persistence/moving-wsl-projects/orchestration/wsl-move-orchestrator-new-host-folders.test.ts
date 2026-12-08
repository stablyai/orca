import { describe, expect, it } from 'vitest'
import { wslMoveJournalKey } from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence, wslMoveHostDistro } from '../quiescence/wsl-move-scope-guard'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, stateOf } from './wsl-move-orchestrator.test-support'
import { applyWslMoveNewHostAccepted } from './wsl-move-orchestrator-external-transitions'
import { mayStartWslMove } from './wsl-move-orchestrator-transitions'
import {
  movedUnderOldGuid,
  NEW_GUID,
  nothingHeld,
  useNewHostRig
} from './wsl-move-orchestrator-new-host.test-support'

describe('R38 Move to a replaced distro’s host re-takes only projects whose folder it has', () => {
  const { rig, chain, rowOf, start, moveToHost, hostGuid } = useNewHostRig()

  it('keeps an empty replacement’s moves journaled, names the missing projects, and settles', async () => {
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m0', ['repo-1'], { automationsToReenable: ['auto-1'] })
    )
    const automations = [{ id: 'auto-1', enabled: false }]
    const { ports, orchestrator } = start({ host: nothingHeld, automations, folders: [] })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    // Still fenced: no local row comes back for a folder the distro lacks.
    loadWslMoveFence(rig.userDataPath)
    expect(wslMoveHostDistro({ repoId: 'repo-1' })).not.toBeNull()
    expect(automations).toEqual([{ id: 'auto-1', enabled: false }])
    expect(ports.preview).not.toHaveBeenCalled()
    expect(hostGuid()).toBe(NEW_GUID)
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'done', migrationId: 'm0' },
      acceptedDistro: { migrationId: 'm0', distroGuid: NEW_GUID },
      notFoundInNewDistro: { projects: [{ kind: 'repo', id: 'repo-1', name: 'repo-1' }] }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
    await orchestrator.userAction('Ubuntu', 'remove-not-found')
    expect(orchestrator.list()[0]?.notFoundInNewDistro?.projects).toEqual([
      { kind: 'repo', id: 'repo-1', name: 'repo-1', removed: true }
    ])
  })

  it('keeps a project the user removed removed when a later Move names it again', () => {
    const before: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'distro-replaced' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null,
      notFoundInNewDistro: {
        projects: [{ kind: 'repo', id: 'repo-1', name: 'repo-1', removed: true }]
      }
    }
    const lacked = [
      { kind: 'repo' as const, id: 'repo-1', name: 'repo-1' },
      { kind: 'repo' as const, id: 'repo-2', name: 'repo-2' }
    ]
    const after = applyWslMoveNewHostAccepted(before, { migrationId: 'm1' }, NEW_GUID, lacked, 1)
    expect(after.notFoundInNewDistro?.projects).toEqual([
      { kind: 'repo', id: 'repo-1', name: 'repo-1', removed: true },
      { kind: 'repo', id: 'repo-2', name: 'repo-2' }
    ])
  })

  it('re-takes a project the host lacks once the distro is found to have its folder', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator, planned, foldersAsked } = start({
      host: nothingHeld,
      folders: ['/home/dev/repo-1']
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual([])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-1'] } })
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(orchestrator.list()[0]?.notFoundInNewDistro).toBeUndefined()
    // Asked of the new distro, through its host, before anything was dropped.
    expect(foldersAsked).toEqual([['/home/dev/repo-1']])
  })

  it('re-takes the newest move whose folder is there and keeps the older missing one named', async () => {
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m0', ['repo-1'], { automationsToReenable: ['auto-0'] })
    )
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], {
        supersedesMigrationId: 'm0',
        automationsToReenable: ['auto-2']
      })
    )
    const automations = [
      { id: 'auto-0', enabled: false },
      { id: 'auto-2', enabled: false }
    ]
    const { orchestrator, planned } = start({
      host: nothingHeld,
      rows: [rowOf('repo-1'), rowOf('repo-2')],
      automations,
      folders: ['/home/dev/repo-2']
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    expect(automations).toEqual([
      { id: 'auto-0', enabled: false },
      { id: 'auto-2', enabled: true }
    ])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-2'] } })
    expect(orchestrator.list()[0]).toMatchObject({
      acceptedDistro: { migrationId: 'm0', distroGuid: NEW_GUID },
      notFoundInNewDistro: { projects: [{ kind: 'repo', id: 'repo-1', name: 'repo-1' }] }
    })
    // The older move stands for the new GUID, so the offer is not made again.
    await orchestrator.whenIdle()
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).not.toBe('distro-replaced')
  })
})

describe('a move from a project’s menu', () => {
  it('leaves its distro done, so R38 checks it even after the user chose Not now', async () => {
    const ports = fakePorts({
      movedDistros: () => ['Ubuntu'],
      finishedMove: () => ({ migrationId: 'm9', distroGuid: 'old' })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    await orchestrator.userAction('Ubuntu', 'not-now')
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('parked')
    orchestrator.userMoveCommitted('Ubuntu', 'm9')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'done', migrationId: 'm9' })
    ports.checkMovedDistro = async () => 'replaced'
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('distro-replaced')
    await orchestrator.whenIdle()
    orchestrator.dispose()
  })

  it('keeps a release-here decline: nothing auto-moves, and a replacement is still offered', async () => {
    const declined: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'parked', reason: 'declined', cause: 'released-here' },
      attempts: 0,
      appVersion: '1.0.0',
      updatedAt: 0,
      answer: null
    }
    const ports = fakePorts({
      load: () => ({
        kind: 'readable',
        records: new Map([[wslMoveJournalKey('Ubuntu'), declined]]),
        unknownKeys: new Set()
      }),
      movedDistros: () => ['Ubuntu'],
      finishedMove: () => ({ migrationId: 'm9', distroGuid: 'old' })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    orchestrator.userMoveCommitted('Ubuntu', 'm9')
    const record = orchestrator.list()[0]!
    expect(record).toMatchObject({
      state: { kind: 'done', migrationId: 'm9' },
      answer: { choice: 'not-asked' }
    })
    expect(mayStartWslMove(record, 'connect', ports.now(), ports.appVersion)).toBe(false)
    ports.checkMovedDistro = async () => 'replaced'
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('distro-replaced')
    expect(orchestrator.list()[0]?.answer).toEqual({ choice: 'not-asked' })
    await orchestrator.whenIdle()
    orchestrator.dispose()
  })
})
