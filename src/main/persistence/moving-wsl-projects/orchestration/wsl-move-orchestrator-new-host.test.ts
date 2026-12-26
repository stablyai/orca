import { describe, expect, it, vi } from 'vitest'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { blocker, ready, stateOf } from './wsl-move-orchestrator.test-support'
import {
  movedUnderOldGuid,
  NEW_GUID,
  nothingHeld,
  useNewHostRig
} from './wsl-move-orchestrator-new-host.test-support'

describe('Move to a replaced distro’s host, through the real plan and registry', () => {
  const { rig, chain, rowOf, start, moveToHost, hostGuid } = useNewHostRig()

  it('accepts a host holding everything under the registry’s new GUID, so the offer settles', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    const { ports, orchestrator } = start({ host: held })
    await moveToHost(orchestrator)
    expect(ports.start).not.toHaveBeenCalled()
    expect(chain()).toEqual(['m0'])
    expect(hostGuid()).toBe(NEW_GUID)
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'done', migrationId: 'm0' },
      answer: { choice: 'not-asked' },
      acceptedDistro: { migrationId: 'm0', distroGuid: NEW_GUID }
    })
    expect(orchestrator.list()[0]?.userAsked).toBeUndefined()
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
  })

  it('moves the projects still on Windows with the same click onto a copy that holds the rest', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    const { ports, orchestrator, planned } = start({
      host: held,
      rows: [rowOf('repo-1'), rowOf('repo-2')]
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-2'] } })
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(orchestrator.list()[0]?.acceptedDistro).toEqual({
      migrationId: 'm0',
      distroGuid: NEW_GUID
    })
  })

  it('starts that move as the user’s own once busy work ends, with Orca’s own moves off', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    const { ports, orchestrator } = start({
      host: held,
      rows: [rowOf('repo-1'), rowOf('repo-2')]
    })
    ports.autoMovesBridgeProjects = () => false
    const { preview } = ports
    ports.preview = async (distro) => ready(distro, [blocker])
    await moveToHost(orchestrator)
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('deferred')
    expect(ports.start).not.toHaveBeenCalled()
    ports.preview = preview
    await ports.advance(6 * 60 * 60_000)
    await orchestrator.whenIdle()
    expect(vi.mocked(ports.start).mock.calls.map(([, , , initiator]) => initiator)).toEqual([
      'user'
    ])
  })

  it('moves nothing however often Retry comes, also while the registry is unreadable', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = start({
      host: nothingHeld,
      rows: [rowOf('repo-1'), rowOf('repo-2')]
    })
    const retry = async () => {
      await orchestrator.userAction('Ubuntu', 'retry')
      await orchestrator.whenIdle()
    }
    await retry()
    await retry()
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    ports.checkMovedDistro = async () => 'unknown'
    await retry()
    expect(stateOf(orchestrator, 'Ubuntu')).toMatchObject({ kind: 'distro-replaced' })
    expect(chain()).toEqual(['m0'])
    expect(ports.start).not.toHaveBeenCalled()
  })

  it('re-takes what the host lacks under the new GUID, with its automations back on', async () => {
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m0', ['repo-1'], { automationsToReenable: ['auto-1'] })
    )
    const automations = [{ id: 'auto-1', enabled: false }]
    const { ports, orchestrator, planned } = start({ host: nothingHeld, automations })
    await moveToHost(orchestrator)
    expect(chain()).toEqual([])
    // The re-take connects this host record, so its journal carries the new GUID.
    expect(hostGuid()).toBe(NEW_GUID)
    expect(automations).toEqual([{ id: 'auto-1', enabled: true }])
    expect(planned()).toMatchObject({ outcome: 'ready', plan: { repoIds: ['repo-1'] } })
    expect(ports.start).toHaveBeenCalledTimes(1)
    expect(orchestrator.list()[0]?.answer).toBeNull()
    // A late second click finds no offer any more.
    await orchestrator.userAction('Ubuntu', 'move-to-new-host')
    await orchestrator.whenIdle()
    expect(ports.preview).toHaveBeenCalledTimes(1)
  })

  it('keeps projects the host holds fenced: no duplicate rows on a partly restored host', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], { supersedesMigrationId: 'm0' })
    )
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1, repos: [] }
    const { orchestrator, planned } = start({
      host: held,
      rows: [rowOf('repo-1'), rowOf('repo-2')]
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    expect(planned()).toMatchObject({
      outcome: 'ready',
      plan: { repoIds: ['repo-2'], heldByHost: [] }
    })
  })
})
