import { describe, expect, it } from 'vitest'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { stateOf } from './wsl-move-orchestrator.test-support'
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
    await orchestrator.trigger('Ubuntu', 'connect')
    await orchestrator.recheckMovedDistros()
    expect(stateOf(orchestrator, 'Ubuntu')?.kind).toBe('done')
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
