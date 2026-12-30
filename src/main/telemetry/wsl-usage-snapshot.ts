// Count distro identities locally; only buckets/booleans reach the telemetry payload.
import type {
  WslBridgeHoldReason,
  WslBridgeStaysOnReason
} from '#shared/remote-runtime/wsl-hosts/wsl-bridge-hold-reason'
import type { WslHostsGateState } from '../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import type {
  WslHostsMovedProjects,
  WslHostsPolicyState
} from '../../shared/remote-runtime/wsl-hosts/wsl-hosts-policy'
import type { Repo } from '../../shared/repository/repo-types'
import type { ProjectExecutionRuntimeResolution } from '../../shared/execution-host/project-execution-runtime'
import {
  isDrvfsLinuxPath,
  parseWslUncPath,
  wslHostMovableDistroOfPath
} from '../../shared/file-access/wsl-paths'
import {
  wslMoveHostDistro,
  type WslMoveProjectRef
} from '../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { toWslDistroUncPath } from '../../shared/wsl-move/wsl-mapped-drive-paths'
import {
  wslMappedDriveLastKnownShare,
  wslMappedDriveLetterForCheck
} from '../wsl/filesystem/wsl-mapped-drive-last-known-read'
import type { WslMoveOrchestratorRecord } from '../../shared/wsl-move/wsl-move-orchestrator-types'
import { countWslBridgeProjects } from './wsl-usage-bridge-projects'
import type { WslUnmovableBridgeProjects } from './wsl-usage-unmovable-projects'
import type { WslUsageMoveState } from './wsl-usage-move-state'
import type { UnprovenLegacyAuthDistros } from '../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-free-distros'
import type { LegacyWslAuthDrainOutcome } from '../codex-accounts/legacy-wsl-auth-drain/legacy-wsl-auth-drain-outcomes'
import type { WslMoveAutoMoveState } from './wsl-move-auto-move-state'
import type { WslBridgeHoldDetails } from '#shared/wsl-move/wsl-move-unverifiable-reason'
import type { WslBridgeOfflineState } from '../wsl/host-lifecycle/wsl-bridge-offline-rollout'
import {
  bucketWslUsageCount,
  type WslUsageSnapshotProps
} from '../../shared/telemetry/schemas/telemetry-wsl-usage-event-schemas'

export type WslUsageProjectLocation = 'distro_fs' | 'windows_drive'

export type WslUsageProject = {
  location: WslUsageProjectLocation
  kind: 'git' | 'folder'
  /** Distro name, or null for "the default distro"; only ever counted. */
  distro: string | null
  /** A movable project run from Windows, on `\\wsl$` or a drive mapped to it; `moved` once a move took it to the host. */
  bridge?: 'unmoved' | 'moved'
  /** A folder workspace rather than a repo; never sent. */
  folderWorkspace?: true
}

export type WslUsageDistro = {
  /** Only joins bridge projects to their WSL version; never sent. */
  distro?: string
  version: 1 | 2 | null
  state: 'running' | 'stopped'
}

export type WslUsageSnapshotInput = {
  /** Raw Lxss registrations (Docker's included); null when the registry could not be read. */
  registeredDistroCount: number | null
  /** User distros (Docker Desktop's excluded) with WSL version and running state. */
  userDistros: readonly WslUsageDistro[]
  /** False when running state wasn't probed; `distros_running` is then omitted, not reported as 0. */
  distrosRunningKnown?: boolean
  wslPackageVersion: string | null
  wslAvailableCached: boolean | null
  projects: readonly WslUsageProject[]
  /** Bridge projects no move can take. */
  unmovableBridgeProjects: WslUnmovableBridgeProjects
  /** Of the Windows-drive WSL git repos, those with a linked worktree WSL Git made. */
  windowsDriveReposWithWslWorktrees: number
  wslHostsGateOpen: boolean
  wslHostsGateState?: WslHostsGateState
  wslHostsSettingOn?: boolean
  /** The cached remote policy applied at launch; absent when the internal gate left it unread. */
  wslHostsPolicy?: WslHostsPolicyState | null
  /** What an applied block asks for moved projects; absent when nothing blocks. */
  wslHostsMovedProjects?: WslHostsMovedProjects | null
  /** The move orchestrator's records; null or absent while it isn't running. */
  moveRecords?: readonly WslMoveOrchestratorRecord[] | null
  autoMoveState?: WslMoveAutoMoveState
  bridgeOfflineState?: WslBridgeOfflineState
  bridgeStaysOnReason?: WslBridgeStaysOnReason | null
  bridgeHoldReasons?: WslBridgeHoldReason[]
  bridgeHoldDetails?: WslBridgeHoldDetails
  servedByOrcaServe?: boolean
  ghFromDefaultDistro?: boolean
  glabFromDefaultDistro?: boolean
  /** Null: on a drive whose target isn't known. */
  floatingFolderInDistro?: boolean | null
  moveState?: WslUsageMoveState
  /** Distros per legacy Codex auth drain outcome this run; null before any drain ran. */
  codexAuthDrain?: Record<LegacyWslAuthDrainOutcome, number> | null
  /** User distros not proven free of a retired Codex sign-in; null when the registry is unread. */
  unprovenCodexAuth?: UnprovenLegacyAuthDistros | null
}

/** `2.4.13.0` → `2.4`; anything else is dropped rather than sent. */
export function toWslMajorMinor(version: string | null): string | null {
  const match = version?.trim().match(/^(\d{1,3})\.(\d{1,3})(?:\.|$)/)
  return match ? `${Number(match[1])}.${Number(match[2])}` : null
}

function runtimeWslDistro(resolution: ProjectExecutionRuntimeResolution | undefined): {
  wsl: boolean
  distro: string | null
} {
  if (resolution?.status === 'resolved') {
    return resolution.runtime.kind === 'wsl'
      ? { wsl: true, distro: resolution.runtime.distro }
      : { wsl: false, distro: null }
  }
  // A WSL choice whose distro is missing is still a WSL-backed project.
  if (resolution?.status === 'repair-required') {
    return { wsl: true, distro: resolution.repair.preferredRuntime.distro }
  }
  return { wsl: false, distro: null }
}

type LocalRow = Pick<Repo, 'orcadRetained'>

/** Moved per the journal (as the orchestrator's in-use check reads it), or its retained source row. */
export const isMovedWslRow = (row: LocalRow, ref: WslMoveProjectRef): boolean =>
  row.orcadRetained !== undefined || wslMoveHostDistro(ref) !== null

/** A mapped drive's path as its last known share; never opens the drive. */
export function asSharePath(path: string): string {
  const letter = wslMappedDriveLetterForCheck(path)
  const share = letter && wslMappedDriveLastKnownShare(letter)?.share
  return share ? toWslDistroUncPath(path, [{ letter, share }]) : path
}

/** On a drive that may lead into a distro, so a bridge count of 0 can't vouch for the project. */
export function isOnUnknownDrive(path: string): boolean {
  const letter = wslMappedDriveLetterForCheck(path)
  const known = letter && wslMappedDriveLastKnownShare(letter)
  // An older build saved "nowhere" without saying whether the lookup had failed.
  const isKnown = known && (known.share !== null || known.lookup === 'read')
  return letter !== null && !isKnown
}

/** A project (repo or folder workspace) on this machine: in a distro when its path is a `\\wsl$` share or on a drive mapped to one, else a Windows drive run through WSL. */
export function classifyLocalWslProject(
  repo: Pick<Repo, 'path' | 'kind' | 'orcadRetained'>,
  ref: WslMoveProjectRef,
  resolution: ProjectExecutionRuntimeResolution | undefined
): WslUsageProject | null {
  const kind = repo.kind === 'folder' ? 'folder' : 'git'
  const path = asSharePath(repo.path)
  const unc = parseWslUncPath(path)
  if (unc) {
    // A `\\wsl$\<d>\mnt\c` path is a Windows drive the mover refuses, so it is no bridge project.
    if (!wslHostMovableDistroOfPath(path)) {
      return { location: 'distro_fs', kind, distro: unc.distro }
    }
    const bridge = isMovedWslRow(repo, ref) ? 'moved' : 'unmoved'
    return { location: 'distro_fs', kind, distro: unc.distro, bridge }
  }
  const runtime = runtimeWslDistro(resolution)
  return runtime.wsl ? { location: 'windows_drive', kind, distro: runtime.distro } : null
}

/** A project on a WSL-distro host: its path is a Linux path, `/mnt/<x>` being a Windows drive. */
export function classifyWslHostProject(
  repo: Pick<Repo, 'path' | 'kind'>,
  distro: string
): WslUsageProject {
  return {
    location: isDrvfsLinuxPath(repo.path) ? 'windows_drive' : 'distro_fs',
    kind: repo.kind === 'folder' ? 'folder' : 'git',
    distro
  }
}

function count<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  return items.reduce((total, item) => (predicate(item) ? total + 1 : total), 0)
}

export function buildWslUsageSnapshot(input: WslUsageSnapshotInput): WslUsageSnapshotProps {
  const { projects, userDistros } = input
  const version = toWslMajorMinor(input.wslPackageVersion)
  // Fold distro identity case-insensitively; null denotes the default.
  const projectDistros = new Set(projects.map((project) => project.distro?.toLowerCase() ?? ''))
  return {
    wsl_installed:
      (input.registeredDistroCount ?? 0) > 0 ||
      version !== null ||
      input.wslAvailableCached === true,
    ...(version ? { wsl_version: version } : {}),
    distro_registry_readable: input.registeredDistroCount !== null,
    distros_installed: bucketWslUsageCount(userDistros.length),
    ...(input.distrosRunningKnown === false
      ? {}
      : {
          distros_running: bucketWslUsageCount(count(userDistros, (d) => d.state === 'running'))
        }),
    distros_wsl1: bucketWslUsageCount(count(userDistros, (d) => d.version === 1)),
    distros_wsl2: bucketWslUsageCount(count(userDistros, (d) => d.version === 2)),
    projects_wsl_total: bucketWslUsageCount(projects.length),
    projects_wsl_distro_fs: bucketWslUsageCount(count(projects, (p) => p.location === 'distro_fs')),
    projects_wsl_windows_drive: bucketWslUsageCount(
      count(projects, (p) => p.location === 'windows_drive')
    ),
    projects_wsl_git: bucketWslUsageCount(count(projects, (p) => p.kind === 'git')),
    projects_wsl_folder: bucketWslUsageCount(count(projects, (p) => p.kind === 'folder')),
    projects_wsl_windows_drive_wsl_worktrees: bucketWslUsageCount(
      input.windowsDriveReposWithWslWorktrees
    ),
    project_distros_used: bucketWslUsageCount(projectDistros.size),
    wsl_hosts_gate_open: input.wslHostsGateOpen,
    ...(input.wslHostsGateState ? { wsl_hosts_gate_state: input.wslHostsGateState } : {}),
    ...(input.wslHostsSettingOn === undefined
      ? {}
      : { wsl_hosts_setting_on: input.wslHostsSettingOn }),
    ...(input.wslHostsPolicy ? { wsl_hosts_policy: input.wslHostsPolicy } : {}),
    ...(input.wslHostsMovedProjects
      ? { wsl_hosts_moved_projects: input.wslHostsMovedProjects }
      : {}),
    ...(input.autoMoveState ? { wsl_move_auto_move: input.autoMoveState } : {}),
    ...(input.bridgeOfflineState ? { wsl_bridge_offline: input.bridgeOfflineState } : {}),
    ...(input.bridgeStaysOnReason ? { wsl_bridge_stays_on_reason: input.bridgeStaysOnReason } : {}),
    ...(input.bridgeHoldReasons?.length
      ? { wsl_bridge_hold_reasons: input.bridgeHoldReasons }
      : {}),
    ...(input.bridgeHoldDetails?.unverifiable?.length
      ? { wsl_bridge_hold_unverifiable_reasons: input.bridgeHoldDetails.unverifiable }
      : {}),
    ...(input.bridgeHoldDetails?.conflictWith?.length
      ? { wsl_bridge_hold_path_conflict_with: input.bridgeHoldDetails.conflictWith }
      : {}),
    ...(input.servedByOrcaServe === undefined
      ? {}
      : { profile_served_by_orca_serve: input.servedByOrcaServe }),
    ...(input.ghFromDefaultDistro === undefined
      ? {}
      : { gh_from_default_distro: input.ghFromDefaultDistro }),
    ...(input.glabFromDefaultDistro === undefined
      ? {}
      : { glab_from_default_distro: input.glabFromDefaultDistro }),
    ...(typeof input.floatingFolderInDistro === 'boolean'
      ? { floating_folder_in_distro: input.floatingFolderInDistro }
      : {}),
    ...countWslBridgeProjects(
      projects.flatMap((project) => (project.bridge && project.distro ? [project] : [])),
      new Map(userDistros.flatMap((d) => (d.distro ? [[d.distro.toLowerCase(), d.version]] : []))),
      input.moveRecords ?? null
    ),
    bridge_projects_unknown_drive: bucketWslUsageCount(input.unmovableBridgeProjects.unknownDrive),
    bridge_projects_windows_drive: bucketWslUsageCount(input.unmovableBridgeProjects.windowsDrive),
    bridge_projects_distro_worktrees: bucketWslUsageCount(
      input.unmovableBridgeProjects.distroWorktrees
    ),
    bridge_projects_distro_location_only: bucketWslUsageCount(
      input.unmovableBridgeProjects.distroLocationOnly
    ),
    bridge_projects_distro_worktrees_drive_move: bucketWslUsageCount(
      input.unmovableBridgeProjects.distroWorktreesDriveMove
    ),
    bridge_projects_missing_drive: bucketWslUsageCount(input.unmovableBridgeProjects.missingDrive),
    ...input.moveState,
    ...(input.codexAuthDrain
      ? {
          codex_auth_drain_nothing: bucketWslUsageCount(input.codexAuthDrain.nothing),
          codex_auth_drain_drained: bucketWslUsageCount(input.codexAuthDrain.drained),
          codex_auth_drain_deferred: bucketWslUsageCount(input.codexAuthDrain.deferred),
          codex_auth_drain_failed: bucketWslUsageCount(input.codexAuthDrain.failed)
        }
      : {}),
    ...(input.unprovenCodexAuth
      ? { codex_auth_drain_unproven: bucketWslUsageCount(input.unprovenCodexAuth.unproven) }
      : {}),
    ...(typeof input.unprovenCodexAuth?.left === 'number'
      ? { codex_auth_drain_unproven_left: bucketWslUsageCount(input.unprovenCodexAuth.left) }
      : {})
  }
}
