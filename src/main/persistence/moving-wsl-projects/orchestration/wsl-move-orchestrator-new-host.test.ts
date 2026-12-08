import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
import { seedWslMoveCutover } from '../../__fixtures__/wsl-mover/wsl-move-journal-seeding'
import { MOVED_REPO } from '../../__fixtures__/wsl-mover/wsl-moved-chat-record-seeding'
import { repo, wslMoverPaths } from '../../__fixtures__/wsl-mover/wsl-mover-profile-rows'
import { computeOrcadMigrationManifestSha256 } from '../../../orcad/migration/orcad-migration-manifest-digest'
import {
  findWslHostDeployment,
  setWslHostDistroId
} from '../../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-operations'
import { writeWslHostDeployment } from '../../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import {
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveJournalKey,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import type { WslMoveOrchestratorRecord } from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { listWslMoveCutoverChain } from '../cutover-recovery/wsl-move-cutover-journal'
import { releaseWslMovesForNewHost } from '../cutover-recovery/wsl-move-new-host-release'
import { wslMoveRowKey } from '../cutover-recovery/wsl-move-retained-source'
import { resetWslMoveDesktopRewriteStoresForTests } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import {
  loadWslMovedChatRecord,
  WSL_MOVED_CHAT_RECORD_FILE
} from '../desktop-state/wsl-moved-chat-record'
import { rememberWslMovedChatRecord } from '../desktop-state/wsl-moved-chat-record-lookup'
import { listAndRecordWslMovedProjects } from '../desktop-state/wsl-moved-projects'
import { planWslMove, type WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import { wslMovedDistroVerdict } from '../quiescence/wsl-move-moved-distro-check'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
// Registry GUIDs as Lxss stores them: the move journaled the old one; Ubuntu now lists the new.
const OLD_GUID = '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8'
const NEW_GUID = 'c0ffee00-1234-4abc-9def-0123456789ab'
const REGISTRATIONS = [{ id: NEW_GUID, distro: 'Ubuntu', version: 2 as const }]
const ENVIRONMENT_ID = 'wsl:Ubuntu'
const nothingHeld: WslMoveHostHolding = {
  repoIds: [],
  folderWorkspaceIds: [],
  highestGeneration: 0
}

/** A finished move into the old distro, its manifest signed with the GUID it moved under. */
function movedUnderOldGuid(
  migrationId: string,
  repoIds: string[],
  extra: Partial<WslMoveCutover> = {}
): WslMoveCutover {
  const cutover = wslMoveCutoverFixture(migrationId, 'retained', extra, { repoIds })
  const { manifestSha256: _sha, ...unsigned } = cutover.manifest
  const signed = { ...unsigned, source: { ...unsigned.source, distroGuid: OLD_GUID } }
  const manifestSha256 = computeOrcadMigrationManifestSha256(signed)
  return { ...cutover, manifestSha256, manifest: { ...signed, manifestSha256 } }
}

describe('R38 Move to a replaced distro’s host, through the real plan and registry', () => {
  let userDataPath: string
  let emptyPath: string
  const running: WslMoveOrchestrator[] = []
  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-new-host-'))
    emptyPath = mkdtempSync(join(tmpdir(), 'wsl-move-new-host-empty-'))
    // The host record still carries the GUID it was added under.
    writeWslHostDeployment(userDataPath, ENVIRONMENT_ID, {
      kind: 'wsl',
      distro: 'Ubuntu',
      distroId: OLD_GUID,
      localPort: 41_000,
      remotePort: 42_000,
      environmentId: ENVIRONMENT_ID,
      createdAt: 0
    })
  })
  afterEach(async () => {
    for (const orchestrator of running.splice(0)) {
      await orchestrator.whenIdle()
      orchestrator.dispose()
    }
    loadWslMoveFence(emptyPath)
    rememberWslMovedChatRecord([])
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(userDataPath, { recursive: true, force: true })
    rmSync(emptyPath, { recursive: true, force: true })
  })

  const chain = () =>
    listWslMoveCutoverChain(userDataPath, wslMoveJournalKey('Ubuntu')).map((m) => m.migrationId)
  const rowOf = (id: string): Repo => repo(id, wslMoverPaths('source').at(`/home/dev/${id}`))

  /** A done Ubuntu the user answered "Don't ask again" for; `host` null is a stopped distro. */
  function start(options: {
    /** 'stopped': the distro is not running; an Error: the running distro's host won't connect. */
    host: WslMoveHostHolding | 'stopped' | Error
    rows?: Repo[]
    automations?: { id: string; enabled: boolean }[]
  }): { ports: Fake; orchestrator: WslMoveOrchestrator; planned: () => unknown } {
    const state = {
      repos: options.rows ?? [rowOf('repo-1')],
      folderWorkspaces: [],
      projectGroups: []
    }
    const automations = options.automations ?? []
    let lastPlan: unknown
    const record: WslMoveOrchestratorRecord = {
      distro: 'Ubuntu',
      state: { kind: 'done', migrationId: chain().at(-1) ?? 'm0' },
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
      movedDistros: () => ['Ubuntu'],
      finishedMove: (distro) => {
        const move = listWslMoveCutoverChain(userDataPath, wslMoveJournalKey(distro)).findLast(
          (cutover) => WSL_MOVE_CUTOVER_PHASES.indexOf(cutover.phase) >= COMMITTED_FROM
        )
        const distroGuid = move?.manifest.source.distroGuid
        return move
          ? { migrationId: move.migrationId, ...(distroGuid ? { distroGuid } : {}) }
          : null
      },
      checkMovedDistro: async (distro, move) =>
        wslMovedDistroVerdict(REGISTRATIONS, distro, move.distroGuid),
      releaseForNewHost: (distro) =>
        releaseWslMovesForNewHost(userDataPath, distro, {
          readHost: async () => {
            const host = options.host
            if (host instanceof Error) {
              throw host
            }
            return host === 'stopped' ? host : { environmentId: ENVIRONMENT_ID, holding: host }
          },
          readRegistrations: async () => REGISTRATIONS,
          adoptDistroGuid: async (environmentId, guid) =>
            setWslHostDistroId(userDataPath, environmentId, guid),
          localRowKeys: () =>
            new Set(state.repos.map(({ id }) => wslMoveRowKey({ kind: 'repo', id }))),
          automationsHere: {
            listHere: () => automations,
            setHere: (updates) => {
              for (const { id, enabled } of updates) {
                automations.find((entry) => entry.id === id)!.enabled = enabled
              }
              return { applied: [...updates] }
            },
            advanceHere: () => {},
            flushHere: async () => {}
          },
          reloadWindow: async () => {}
        }),
      preview: vi.fn(async (distro: string) => {
        const host = options.host
        const holding = host === 'stopped' || host instanceof Error ? nothingHeld : host
        const planned = planWslMove(userDataPath, state, distro, holding)
        lastPlan = planned
        return planned.outcome === 'ready'
          ? ready(distro)
          : { outcome: 'refused' as const, code: planned.code }
      })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return { ports, orchestrator, planned: () => lastPlan }
  }

  async function moveToHost(orchestrator: WslMoveOrchestrator): Promise<void> {
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
  }

  const hostGuid = () => findWslHostDeployment(userDataPath, ENVIRONMENT_ID)?.distroId

  it('accepts a host holding everything under the registry’s new GUID, so the offer settles', async () => {
    seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1 }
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
      userDataPath,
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
    seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    seedWslMoveCutover(
      userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], { supersedesMigrationId: 'm0' })
    )
    const held = { repoIds: ['repo-1'], folderWorkspaceIds: [], highestGeneration: 1 }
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

  it('releases nothing when the newest move’s projects are on the host', async () => {
    seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    seedWslMoveCutover(
      userDataPath,
      movedUnderOldGuid('m1', ['repo-2'], { supersedesMigrationId: 'm0' })
    )
    const held = { repoIds: ['repo-2'], folderWorkspaceIds: [], highestGeneration: 2 }
    const { ports, orchestrator } = start({ host: held, rows: [rowOf('repo-1'), rowOf('repo-2')] })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0', 'm1'])
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('says the distro could not be reached and keeps the offer, starting nothing', async () => {
    seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    const { ports, orchestrator } = start({ host: 'stopped' })
    await moveToHost(orchestrator)
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced', unreachable: true })
    expect(chain()).toEqual(['m0'])
    expect(hostGuid()).toBe(OLD_GUID)
    expect(ports.preview).not.toHaveBeenCalled()
  })

  it('says why a running distro’s host would not connect, and keeps the offer', async () => {
    seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['repo-1']))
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

  it('keeps a moved project with no row here journaled, so its moved chats stay recorded', async () => {
    seedWslMoveCutover(userDataPath, movedUnderOldGuid('m0', ['repo-1']))
    loadWslMoveFence(userDataPath)
    writeFileSync(
      join(userDataPath, WSL_MOVED_CHAT_RECORD_FILE),
      JSON.stringify({ version: 1, projects: [MOVED_REPO] })
    )
    await loadWslMovedChatRecord(userDataPath)
    const { orchestrator } = start({ host: nothingHeld, rows: [] })
    await moveToHost(orchestrator)
    expect(chain()).toEqual(['m0'])
    const listed = await listAndRecordWslMovedProjects(userDataPath, () => ({
      repos: [],
      folderWorkspaces: []
    }))
    expect(listed).toEqual([MOVED_REPO])
  })
})
