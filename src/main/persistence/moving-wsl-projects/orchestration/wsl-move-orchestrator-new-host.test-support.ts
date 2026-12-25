/** Rig for Move to a replaced distro's host: the real plan, journal and host record. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { wslMoveCutoverFixture } from '../../__fixtures__/wsl-mover/wsl-move-cutover-fixture'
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
import { rememberWslMovedChatRecord } from '../desktop-state/wsl-moved-chat-record-lookup'
import { planWslMove, type WslMoveHostHolding } from '../manifest-scope/wsl-move-delta-plan'
import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import { wslMovedDistroVerdict } from '../quiescence/wsl-move-moved-distro-check'
import { WslMoveOrchestrator } from '../wsl-move-orchestrator'
import { fakePorts, ready, stateOf, type Fake } from './wsl-move-orchestrator.test-support'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
// Registry GUIDs as Lxss stores them: the move journaled the old one; Ubuntu now lists the new.
export const OLD_GUID = '6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8'
export const NEW_GUID = 'c0ffee00-1234-4abc-9def-0123456789ab'
const REGISTRATIONS = [{ id: NEW_GUID, distro: 'Ubuntu', version: 2 as const }]
const ENVIRONMENT_ID = 'wsl:Ubuntu'
export const nothingHeld: WslMoveHostHolding = {
  repoIds: [],
  folderWorkspaceIds: [],
  highestGeneration: 0,
  repos: []
}

/** A finished move into the old distro, its manifest signed with the GUID it moved under. */
export function movedUnderOldGuid(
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

export type NewHostRigOptions = {
  /** 'stopped': the distro is not running; an Error: the running distro's host won't connect. */
  host: WslMoveHostHolding | 'stopped' | Error
  rows?: Repo[]
  automations?: { id: string; enabled: boolean }[]
  /** Linux paths the new distro has; every one when unset. */
  folders?: readonly string[]
  /** Unsaved text no save keeps, by file; [] for a window that did not save. */
  unkeptFiles?: string[]
}

/** Registers a fresh profile per test; `start` builds a done Ubuntu answered "Don't ask again". */
export function useNewHostRig() {
  const rig = { userDataPath: '', emptyPath: '' }
  const running: WslMoveOrchestrator[] = []
  beforeEach(() => {
    rig.userDataPath = mkdtempSync(join(tmpdir(), 'wsl-move-new-host-'))
    rig.emptyPath = mkdtempSync(join(tmpdir(), 'wsl-move-new-host-empty-'))
    // The host record still carries the GUID it was added under.
    writeWslHostDeployment(rig.userDataPath, ENVIRONMENT_ID, {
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
    loadWslMoveFence(rig.emptyPath)
    rememberWslMovedChatRecord([])
    resetWslMoveDesktopRewriteStoresForTests()
    rmSync(rig.userDataPath, { recursive: true, force: true })
    rmSync(rig.emptyPath, { recursive: true, force: true })
  })

  const chain = () =>
    listWslMoveCutoverChain(rig.userDataPath, wslMoveJournalKey('Ubuntu')).map((m) => m.migrationId)
  const rowOf = (id: string): Repo => repo(id, wslMoverPaths('source').at(`/home/dev/${id}`))

  function start(options: NewHostRigOptions): {
    ports: Fake
    orchestrator: WslMoveOrchestrator
    planned: () => unknown
    foldersAsked: string[][]
  } {
    const { userDataPath } = rig
    const state = {
      repos: options.rows ?? [rowOf('repo-1')],
      folderWorkspaces: [],
      projectGroups: [],
      savedTabs: { tabsByWorktree: {} }
    }
    const automations = options.automations ?? []
    let lastPlan: unknown
    const foldersAsked: string[][] = []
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
          foldersPresent: async (_environmentId, paths) => {
            foldersAsked.push([...paths])
            return new Set(
              paths.filter((path) => !options.folders || options.folders.includes(path))
            )
          },
          adoptDistroGuid: async (environmentId, guid) =>
            setWslHostDistroId(userDataPath, environmentId, guid),
          localRowKeys: () =>
            new Set(state.repos.map(({ id }) => wslMoveRowKey({ kind: 'repo', id }))),
          lockWindow: async () =>
            options.unkeptFiles ? { unkeptFiles: options.unkeptFiles } : null,
          unlockWindow: () => {},
          reloadWindow: async () => {}
        }),
      turnOnRetakeAutomations: async (ids) => {
        for (const entry of automations) {
          entry.enabled ||= ids.includes(entry.id)
        }
      },
      preview: vi.fn(async (distro: string) => {
        const host = options.host
        const holding = host === 'stopped' || host instanceof Error ? nothingHeld : host
        const planned = planWslMove(userDataPath, state, distro, holding)
        lastPlan = planned
        return planned.outcome === 'ready'
          ? {
              ...ready(distro),
              repoIds: [...planned.plan.repoIds],
              folderWorkspaceIds: [...planned.plan.folderWorkspaceIds]
            }
          : { outcome: 'refused' as const, code: planned.code }
      })
    })
    const orchestrator = new WslMoveOrchestrator(ports)
    running.push(orchestrator)
    return { ports, orchestrator, planned: () => lastPlan, foldersAsked }
  }

  async function moveToHost(orchestrator: WslMoveOrchestrator): Promise<void> {
    await orchestrator.trigger('Ubuntu', 'connect')
    expect(stateOf(orchestrator, 'Ubuntu')).toEqual({ kind: 'distro-replaced' })
    await orchestrator.userAction('Ubuntu', 'retry')
    await orchestrator.whenIdle()
  }

  const hostGuid = () => findWslHostDeployment(rig.userDataPath, ENVIRONMENT_ID)?.distroId

  return { rig, chain, rowOf, start, moveToHost, hostGuid }
}
