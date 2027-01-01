/** Exports a planned move, leaving out only the projects whose saved state can't be. */
import type { WslMoveRefusal, WslMoveRequest } from '#shared/wsl-move/wsl-move-driver-types'
import { errorMessage } from '#shared/errors/error-message'
import { findUnsupportedMigrationBlobKind } from '#shared/orcad-migration/orcad-migration-blob-transfer'
import { wslMoveSourcePathToLinux } from '#shared/wsl-move/wsl-mapped-drive-paths'
import { CrossStoreLinkedWorkspaceMoveError } from '#shared/worktree/lineage/cross-store-lineage-move-refusal'
import {
  ORCAD_MIGRATION_SCROLLBACK_OVER_LIMIT,
  type OrcadMigrationScrollbackDigests
} from '../../migrating-orcad-catalog/source/scrollback/orcad-source-scrollback-state'
import type { WslMovePlan } from '../manifest-scope/wsl-move-delta-plan'
import {
  assertWslMoveManifestFits,
  WslMoveManifestTooLargeError,
  wslMovePauseGrowthBytes
} from '../manifest-scope/wsl-move-manifest-budget'
import {
  type WslMoveManifestExport,
  type WslMoveManifestExportRequest,
  WslMoveScopeChangedError
} from '../manifest-scope/wsl-move-manifest-export'
import { wslMoveRowKey, type WslMoveRowRef } from '../cutover-recovery/wsl-move-retained-source'
import { isLocalWslMoveRow } from '../quiescence/wsl-move-scope-guard'
import {
  type WslMoveDriveWorkspaces,
  wslMovePlannedDriveWorkspaces
} from '../manifest-scope/wsl-move-drive-workspaces'
import type { WslMoveScope } from '../manifest-scope/wsl-move-scope'
import {
  leaveOutBlockedWslMoveProjects,
  wslMoveLinkedProjects,
  wslMoveProjectsMovingTogether,
  type WslMoveExportCheck
} from './wsl-move-driver-blocked-projects'
import type { WslMoveDriverDeps, WslMoveHost } from './wsl-move-driver-ports'

export function refusal(
  code: WslMoveRefusal['code'],
  extra: Omit<WslMoveRefusal, 'outcome' | 'code'> = {}
): WslMoveRefusal {
  return { outcome: 'refused', code, ...extra }
}

/** The exporter's "a planned row is gone": the plan is stale, so the user plans again. */
export function isWslMoveScopeChanged(error: unknown): boolean {
  return error instanceof WslMoveScopeChangedError
}

export function manifestTooLargeRefusal(error: unknown): WslMoveRefusal | null {
  return error instanceof WslMoveManifestTooLargeError
    ? refusal('wsl_move_manifest_too_large', {
        largestPart: error.largestPart,
        tooLarge: error.size
      })
    : null
}

/** Fixed id and clock, so a re-export of unchanged state signs the same digest. */
export function exportRequestOf(
  prepared: {
    plan: WslMovePlan
    host: Pick<WslMoveHost, 'environmentId' | 'distroGuid' | 'capabilities'>
  },
  migrationId: string,
  startedAt: Date,
  daemonHistoryLeaf?: (tabId: string, leafId: string) => boolean
): WslMoveManifestExportRequest {
  const { plan, host } = prepared
  return {
    ...(daemonHistoryLeaf ? { daemonHistoryLeaf } : {}),
    migrationId,
    now: () => startedAt,
    distro: plan.distro,
    ...(host.distroGuid ? { distroGuid: host.distroGuid } : {}),
    destinationEnvironmentId: host.environmentId,
    generation: plan.generation,
    repoIds: plan.repoIds,
    folderWorkspaceIds: plan.folderWorkspaceIds,
    ...(plan.hostProjectGroupIds ? { hostProjectGroupIds: plan.hostProjectGroupIds } : {}),
    runHistoryAsBlob: !findUnsupportedMigrationBlobKind(
      [{ blobKind: 'automation-run-history' }],
      host.capabilities
    ),
    ...(plan.mappedDrives?.length ? { mappedDrives: plan.mappedDrives } : {}),
    ...(plan.driveFolders?.length ? { driveFolders: plan.driveFolders } : {}),
    ...(plan.unmovedPaths?.length ? { unmovedPaths: plan.unmovedPaths } : {}),
    ...(plan.stayingFolders?.length ? { stayingFolders: plan.stayingFolders } : {})
  }
}

/** A blocker of the whole move's size: leaving some projects out would only hide it. */
class WholeWslMoveBlockedError extends Error {
  constructor(readonly reasons: string[]) {
    super(ORCAD_MIGRATION_SCROLLBACK_OVER_LIMIT)
  }
}

/** No project of the whole distro exports. Reads as the first failure, and names each project. */
export class NoWslMoveProjectExportsError extends Error {
  constructor(
    cause: unknown,
    readonly refused: WslMoveScope['refused']
  ) {
    super(errorMessage(cause), { cause })
  }
}

const RETIRED_NAMES_OVER_LIMIT = 'orcad_migration_dormant_retired_names_over_limit'
const RETIRED_NAMES_REASON =
  'Orca keeps the names of workspaces removed from this project so it never reuses them, and it has more than the 2,048 a move can carry'

function userFacingReasons(error: unknown): string[] {
  if (error instanceof CrossStoreLinkedWorkspaceMoveError) {
    return [error.message]
  }
  return error instanceof Error && error.message === RETIRED_NAMES_OVER_LIMIT
    ? [RETIRED_NAMES_REASON]
    : []
}

type FailedCheck = {
  reasons: readonly string[]
  blockedBy?: WslMoveManifestExport['blockedBy']
  error?: unknown
}

/** Size limits belong to the whole move, and a stale plan is planned again: neither is one project's. */
function isWholeMoveFailure(error: unknown): boolean {
  return (
    isWslMoveScopeChanged(error) ||
    error instanceof WholeWslMoveBlockedError ||
    (error instanceof Error && /_too_(large|many)\b/.test(error.message))
  )
}

/** Checked before the pause: no terminal is put to sleep only to find the move too large. */
function assertFitsOncePaused({ manifest }: WslMoveManifestExport, spareBytes = 0): void {
  assertWslMoveManifestFits(manifest, wslMovePauseGrowthBytes(manifest) + spareBytes)
}

export const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export async function exportPlannedWslMove(
  deps: Pick<WslMoveDriverDeps, 'exportManifest' | 'crossProjectRows' | 'readCatalog'>,
  args: {
    plan: WslMovePlan
    driveWorkspaces: WslMoveDriveWorkspaces
    host: WslMoveHost
    migrationId: string
    startedAt: Date
    request: WslMoveRequest
    /** Kept free beside what the pause usually adds. */
    spareBytes?: number
  }
): Promise<{ plan: WslMovePlan; exported: WslMoveManifestExport } | WslMoveRefusal> {
  const { host, migrationId, startedAt, request } = args
  const scrollbackDigests: OrcadMigrationScrollbackDigests = new Map()
  const check = (plan: WslMovePlan): WslMoveExportCheck<WslMoveManifestExport> & FailedCheck => {
    try {
      const exported = deps.exportManifest({
        ...exportRequestOf({ plan, host }, migrationId, startedAt),
        scrollbackDigests
      })
      if (exported.blockers.includes(ORCAD_MIGRATION_SCROLLBACK_OVER_LIMIT)) {
        throw new WholeWslMoveBlockedError([...exported.blockers])
      }
      return exported.blockers.length > 0
        ? { reasons: exported.blockers, blockedBy: exported.blockedBy }
        : { exported, reasons: [] }
    } catch (error) {
      if (isWholeMoveFailure(error)) {
        throw error
      }
      return { reasons: userFacingReasons(error), error }
    }
  }
  try {
    const whole = check(args.plan)
    if ('exported' in whole) {
      assertFitsOncePaused(whole.exported, args.spareBytes)
      return { plan: args.plan, exported: whole.exported }
    }
    const picked = Boolean(request.repoIds || request.folderWorkspaceIds)
    const { plan, exported, left } = await withoutBlockedProjects(deps, args, whole, check)
    if (!exported) {
      // Earlier projects moved, so what is left stays for its own reasons, each named.
      if (plan.supersedesMigrationId && !picked) {
        return refusal('wsl_move_nothing_new', { refused: plan.refused })
      }
      if (whole.error !== undefined && !picked) {
        throw new NoWslMoveProjectExportsError(whole.error, plan.refused)
      }
    }
    // Projects the user ticked are never quietly dropped: named, so they can be unticked.
    if (!exported || (picked && left.length > 0)) {
      return refusal('wsl_move_export_incomplete', {
        exportReason: whole.blockedBy ?? 'projects_blocked',
        reasons: namedReasons(deps, left),
        ...(picked ? {} : { refused: plan.refused })
      })
    }
    assertFitsOncePaused(exported, args.spareBytes)
    return { plan, exported }
  } catch (error) {
    if (error instanceof WholeWslMoveBlockedError) {
      return refusal('wsl_move_export_incomplete', {
        exportReason: 'scrollback_over_limit',
        reasons: error.reasons
      })
    }
    const tooLarge = manifestTooLargeRefusal(error)
    if (tooLarge) {
      return tooLarge
    }
    if (isWslMoveScopeChanged(error)) {
      return refusal('wsl_move_scope_changed')
    }
    throw error
  }
}

export function wslMovePlanRefs(plan: WslMovePlan): WslMoveRowRef[] {
  return [
    ...plan.repoIds.map((id) => ({ kind: 'repo' as const, id })),
    ...plan.folderWorkspaceIds.map((id) => ({ kind: 'folder' as const, id }))
  ]
}

/** `plan` for only these of its projects. */
export function wslMovePlanOfProjects(
  { plan, driveWorkspaces }: { plan: WslMovePlan; driveWorkspaces: WslMoveDriveWorkspaces },
  refs: readonly WslMoveRowRef[]
): WslMovePlan {
  const ids = (kind: WslMoveRowRef['kind'], planned: readonly string[]): string[] => {
    const wanted = new Set(refs.flatMap((ref) => (ref.kind === kind ? [ref.id] : [])))
    return planned.filter((id) => wanted.has(id))
  }
  const repoIds = ids('repo', plan.repoIds)
  return {
    ...plan,
    repoIds,
    folderWorkspaceIds: ids('folder', plan.folderWorkspaceIds),
    ...wslMovePlannedDriveWorkspaces(driveWorkspaces, repoIds)
  }
}

function localProjects(
  deps: Pick<WslMoveDriverDeps, 'readCatalog'>
): (ref: WslMoveRowRef) => { name: string; path?: string } {
  const { repos, folderWorkspaces } = deps.readCatalog()
  // Local rows only: the host's own row carries the same id.
  const rows = new Map([
    ...repos
      .filter(isLocalWslMoveRow)
      .map(
        (row) =>
          [
            wslMoveRowKey({ kind: 'repo', id: row.id }),
            { name: row.displayName, path: row.path }
          ] as const
      ),
    ...folderWorkspaces
      .filter(isLocalWslMoveRow)
      .map(
        (row) =>
          [
            wslMoveRowKey({ kind: 'folder', id: row.id }),
            { name: row.name, path: row.folderPath }
          ] as const
      )
  ])
  return (ref) => rows.get(wslMoveRowKey(ref)) ?? { name: ref.id }
}

function namedReasons(
  deps: Pick<WslMoveDriverDeps, 'readCatalog'>,
  left: WslMoveScope['refused']
): string[] {
  const projectOf = localProjects(deps)
  return left.flatMap(({ kind, id, reason, details }) => {
    const why =
      reason === 'saved-state-clash'
        ? ['its saved data clashes with another project in this move']
        : (details ?? ["Orca can't move some of its saved data yet"])
    return why.map(
      (detail) => `${projectOf({ kind: kind === 'repo' ? 'repo' : 'folder', id }).name}: ${detail}`
    )
  })
}

async function withoutBlockedProjects(
  deps: Pick<WslMoveDriverDeps, 'crossProjectRows' | 'readCatalog'>,
  { plan, driveWorkspaces }: { plan: WslMovePlan; driveWorkspaces: WslMoveDriveWorkspaces },
  whole: FailedCheck,
  check: (plan: WslMovePlan) => WslMoveExportCheck<WslMoveManifestExport> & FailedCheck
): Promise<{
  plan: WslMovePlan
  exported: WslMoveManifestExport | null
  left: WslMoveScope['refused']
}> {
  const rows = deps.crossProjectRows()
  const groups = wslMoveProjectsMovingTogether(wslMovePlanRefs(plan), rows)
  const only = (refs: readonly WslMoveRowRef[]): WslMovePlan =>
    wslMovePlanOfProjects({ plan, driveWorkspaces }, refs)
  const { moving, exported, left } = await leaveOutBlockedWslMoveProjects(
    groups,
    whole,
    async (refs) => {
      // Each export holds the main thread, so windows get a turn between them.
      await nextTurn()
      return check(only(refs))
    }
  )
  console.warn(
    `[wsl-move] ${left.length} projects of ${plan.distro} stay, their saved state can't move:`,
    whole.error ?? whole.reasons
  )
  const projectOf = localProjects(deps)
  const named = left.map((project) => {
    const ref = {
      kind: project.kind === 'repo' ? ('repo' as const) : ('folder' as const),
      id: project.id
    }
    const unlinked = wslMoveLinkedProjects(ref, moving, rows).map(
      (other) =>
        `The host won't show which of its workspaces are nested with those in ${projectOf(other).name}`
    )
    const { path } = projectOf(ref)
    const hostPath = path && wslMoveSourcePathToLinux(path, plan.distro, plan.mappedDrives)
    return {
      ...project,
      ...(unlinked.length > 0 ? { details: [...(project.details ?? []), ...unlinked] } : {}),
      ...(hostPath ? { hostPath } : {})
    }
  })
  return { plan: { ...only(moving), refused: [...plan.refused, ...named] }, exported, left: named }
}
