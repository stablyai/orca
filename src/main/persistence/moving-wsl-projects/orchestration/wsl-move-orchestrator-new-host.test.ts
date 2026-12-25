import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { MOVED_REPO } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import {
  loadWslMovedChatRecord,
  WSL_MOVED_CHAT_RECORD_FILE
} from '../desktop-state/wsl-moved-chat-record'
import { listAndRecordWslMovedProjects } from '../desktop-state/wsl-moved-projects'
import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import { stateOf } from './wsl-move-orchestrator.test-support'
import { WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS } from './wsl-move-orchestrator-transitions'
import {
  movedUnderOldGuid,
  NEW_GUID,
  nothingHeld,
  OLD_GUID,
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

  it('keeps a re-take’s automations off while the reloaded window cannot answer yet', async () => {
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m0', ['repo-1'], { automationsToReenable: ['auto-1'] })
    )
    const automations = [{ id: 'auto-1', enabled: false }]
    const { ports, orchestrator } = start({ host: nothingHeld, automations })
    const startWhenReady = ports.start
    ports.start = vi.fn(async () => {
      throw new Error('wsl_move_window_unavailable')
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual([])
    expect(automations).toEqual([{ id: 'auto-1', enabled: false }])
    expect(orchestrator.list()[0]).toMatchObject({
      state: { kind: 'backoff' },
      retakeAutomations: ['auto-1']
    })
    ports.start = startWhenReady
    await ports.advance(WSL_MOVE_ORCHESTRATOR_UNCOUNTED_RETRY_MS)
    await orchestrator.whenIdle()
    expect(automations).toEqual([{ id: 'auto-1', enabled: true }])
    expect(orchestrator.list()[0]?.retakeAutomations).toBeUndefined()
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

  it('re-takes an older move’s project behind a newest move the host holds', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    seedWslMoveCutover(
      rig.userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], { supersedesMigrationId: 'm0' })
    )
    const held = { repoIds: ['repo-2'], folderWorkspaceIds: [], highestGeneration: 2, repos: [] }
    const { orchestrator, planned } = start({
      host: held,
      rows: [rowOf('repo-1'), rowOf('repo-2')]
    })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0', 'm1'])
    expect(planned()).toMatchObject({
      outcome: 'ready',
      plan: { repoIds: ['repo-1'], heldByHost: [] }
    })
  })

  it('says the distro could not be reached and keeps the offer, starting nothing', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = start({ host: 'stopped' })
    await moveToHost(orchestrator)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced', unreachable: true })
    expect(chain()).toEqual(['m0'])
    expect(hostGuid()).toBe(OLD_GUID)
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('says why a running distro’s host would not connect, and keeps the offer', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const refusal = new Error('orcad_identity_mismatch: not this host’s Orca server')
    const { ports, orchestrator } = start({ host: refusal })
    await moveToHost(orchestrator)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'distro-replaced',
      error: refusal.message
    })
    expect(chain()).toEqual(['m0'])
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('gives nothing back while unsaved text would be lost, and names its files', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = start({ host: nothingHeld, unkeptFiles: ['edited-diff.ts'] })
    await moveToHost(orchestrator)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'distro-replaced',
      unsavedText: ['edited-diff.ts']
    })
    expect(chain()).toEqual(['m0'])
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('keeps a long connect error whole where the offer truncates it', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    // The 2,000-unit cap lands inside this emoji, so a bare slice would leave half of it.
    const refusal = new Error(`${'x'.repeat(1_999)}😀 tail`)
    const { orchestrator } = start({ host: refusal })
    await moveToHost(orchestrator)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({
      kind: 'distro-replaced',
      error: 'x'.repeat(1_999)
    })
  })

  it('keeps a moved project with no row here journaled, so its moved chats stay recorded', async () => {
    seedWslMoveCutover(rig.userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    loadWslMoveFence(rig.userDataPath)
    writeFileSync(
      join(rig.userDataPath, WSL_MOVED_CHAT_RECORD_FILE),
      JSON.stringify({ version: 1, projects: [MOVED_REPO] })
    )
    await loadWslMovedChatRecord(rig.userDataPath)
    const { orchestrator } = start({ host: nothingHeld, rows: [] })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    const listed = await listAndRecordWslMovedProjects(rig.userDataPath, () => ({
      repos: [],
      folderWorkspaces: []
    }))
    expect(listed).toEqual([MOVED_REPO])
  })
})
