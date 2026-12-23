import { describe, expect, it } from 'vitest'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { loadWslMoveFence, wslMoveHostDistro } from '../quiescence/wsl-move-scope-guard'
import { stateOf } from './wsl-move-orchestrator.test-support'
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
      newDistroProjects: {
        projects: [
          {
            kind: 'repo',
            id: 'repo-1',
            name: 'repo-1',
            path: '/home/dev/repo-1',
            folder: 'missing'
          }
        ]
      }
    })
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
    await orchestrator.userAction('Ubuntu', 'remove-not-found')
    expect(orchestrator.list()[0]?.newDistroProjects?.projects).toEqual([
      {
        kind: 'repo',
        id: 'repo-1',
        name: 'repo-1',
        path: '/home/dev/repo-1',
        folder: 'missing',
        removed: true
      }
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
    expect(orchestrator.list()[0]?.newDistroProjects).toBeUndefined()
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
      newDistroProjects: {
        projects: [
          {
            kind: 'repo',
            id: 'repo-1',
            name: 'repo-1',
            path: '/home/dev/repo-1',
            folder: 'missing'
          }
        ]
      }
    })
    // The older move stands for the new GUID, so the offer is not made again.
    await orchestrator.whenIdle()
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).not.toBe('distro-replaced')
  })

  it('re-takes a present project of a move whose sibling is missing, and names the missing one', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1', 'repo-2']))
    const { orchestrator, planned } = start({
      host: nothingHeld,
      rows: [rowOf('repo-1'), rowOf('repo-2')],
      folders: ['/home/dev/repo-1']
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-1'] } })
    expect(orchestrator.list()[0]?.newDistroProjects?.projects).toEqual([
      { kind: 'repo', id: 'repo-2', name: 'repo-2', path: '/home/dev/repo-2', folder: 'missing' }
    ])
  })

  it('re-takes an older present move behind a newest missing one', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], { supersedesMigrationId: 'm0' })
    )
    const { orchestrator, planned } = start({
      host: nothingHeld,
      rows: [rowOf('repo-1'), rowOf('repo-2')],
      folders: ['/home/dev/repo-1']
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0', 'm1'])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-1'] } })
    expect(orchestrator.list()[0]?.newDistroProjects?.projects).toEqual([
      { kind: 'repo', id: 'repo-2', name: 'repo-2', path: '/home/dev/repo-2', folder: 'missing' }
    ])
  })

  it('re-takes a rowed project beside a rowless sibling, which stays moved and named', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1', 'repo-2', 'repo-3']))
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    const { orchestrator, planned } = start({
      host: held,
      rows: [rowOf('repo-1'), rowOf('repo-3')],
      folders: ['/home/dev/repo-2', '/home/dev/repo-3']
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-3'] } })
    // The rowless one stays journaled, so its moved chats keep their record.
    loadWslMoveFence(rig.userDataPath)
    expect(wslMoveHostDistro({ repoId: 'repo-2' })).toBe('Ubuntu')
    expect(wslMoveHostDistro({ repoId: 'repo-3' })).toBeNull()
    expect(orchestrator.list()[0]?.newDistroProjects?.projects).toEqual([
      { kind: 'repo', id: 'repo-2', name: 'repo-2', path: '/home/dev/repo-2', folder: 'present' }
    ])
  })
})
