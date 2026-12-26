// Journal-backed fences survive older builds rewriting the profile; freeze quiesced sessions for downgrade.

import {
  type WslMoveCutover,
  type WslMoveCutoverPhase,
  WSL_MOVE_CUTOVER_PHASES,
  wslMoveCutoverScope
} from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  onWslMoveJournalChange,
  scanWslMoveCutovers
} from '../cutover-recovery/wsl-move-cutover-journal'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { comparableWslPath } from '../manifest-scope/wsl-move-comparable-path'
import type {
  WslMappedDrive,
  WslMoveDriveFolder
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { wslMoveScopeRootPaths } from '../manifest-scope/wsl-move-scope-roots'
import { wslMoveAutomationsPending } from '../desktop-state/wsl-move-host-automations-rewrite'
import { getAutomationRunRepoId } from '../../../../shared/automations/history/automation-run-identity'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isDistroWorktreeMoveSettled,
  listDistroWorktreeMoves,
  onDistroWorktreeMoveJournalChange
} from '../../../wsl/filesystem/distro-worktree-move/distro-worktree-move-journal'
import {
  listWslDriveUncConversions,
  onWslDriveUncConversionJournalChange,
  type WslDriveUncConversion
} from '../../../wsl/filesystem/wsl-drive-unc-conversion-journal'

export type WslMoveScopeIds = {
  repoIds: ReadonlySet<string>
  folderWorkspaceIds: ReadonlySet<string>
}

export type WslMoveFenceState = {
  /** Read-only projects shown as Moving. */
  fenced: WslMoveScopeIds
  /** Retained for downgrade, hidden once the host owns them. */
  hidden: WslMoveScopeIds
  /** Preserve quiesced sessions through commit. */
  sessionFrozen: WslMoveScopeIds
  /** Committed, but the host's copy of the session is not written yet. */
  sessionSeedPending: WslMoveScopeIds
  /** The fenced moves' folders, per distro and comparable, for a spawn that names no workspace. */
  fencedRoots: readonly WslMoveFencedRoots[]
  /** The distro whose host owns each hidden row, for the retained entry's label. */
  hostDistro: {
    repoIds: ReadonlyMap<string, string>
    folderWorkspaceIds: ReadonlyMap<string, string>
  }
  /** Each hidden project's move's mapped drives, so a `W:\x` folder reads as the moved project's. */
  hostMappedDrives: ReadonlyMap<string, readonly WslMappedDrive[]>
  /** Carried automations the host confirmed holding, to their distro; their copies here leave every list. */
  hostHeldAutomations: ReadonlyMap<string, string>
  /** Each hidden repo's moved folders on a Windows drive. Only tells whose they are: a chat there keeps its `C:\x`. */
  hostDriveFolders: ReadonlyMap<string, readonly WslMoveDriveFolder[]>
}

export type WslMoveFencedRoots = {
  distro: string
  roots: readonly string[]
  /** The move's mapped drives, from its cutover: a spawn in `W:\x` names a fenced folder too. */
  mappedDrives?: readonly WslMappedDrive[]
}

const phaseIndex = (phase: WslMoveCutoverPhase): number => WSL_MOVE_CUTOVER_PHASES.indexOf(phase)
const FENCED_FROM = phaseIndex('source-fenced')
const HIDDEN_FROM = phaseIndex('destination-committed')
// Sleep writes session state after source-fenced, so freeze only after quiesce.
const SESSION_FROZEN_FROM = phaseIndex('quiesced')

/** Any journal `resolveWslMoveFence` reads; returns the unsubscribe. */
export function onWslMoveFenceJournalChange(listener: (userDataPath: string) => void): () => void {
  const stops = [
    onWslMoveJournalChange(listener),
    onWslDriveUncConversionJournalChange(listener),
    onDistroWorktreeMoveJournalChange(listener)
  ]
  return () => stops.forEach((stop) => stop())
}

/** Unreadable journals force callers to fence every WSL project. */
export function resolveWslMoveFence(userDataPath: string): WslMoveFenceState {
  return withWslDriveUncConversions(wslMoveFenceFromCutovers(scanWslMoveCutovers(userDataPath)), [
    ...listWslDriveUncConversions(userDataPath),
    // Worktrees moving out of the distro hold their project the same way until saved state follows.
    ...listDistroWorktreeMoves(userDataPath)
      .filter((move) => !isDistroWorktreeMoveSettled(move))
      .map(({ distro, worktrees }) => ({
        mappedDrives: windowsDrivesOf(worktrees, distro),
        phase: 'prepared' as const,
        distro,
        repoIds: worktrees.flatMap(({ repoIds }) => repoIds),
        folderWorkspaceIds: [],
        rootPaths: worktrees.flatMap(({ oldPath, targetPath, targetInDistro }) => [
          oldPath,
          targetPath,
          targetInDistro
        ])
      }))
  ])
}

/** The new folders' drives as if mapped to the distro, so that `C:\x` compares like a WSL folder. */
function windowsDrivesOf(
  worktrees: readonly { targetPath: string }[],
  distro: string
): WslMappedDrive[] {
  const letters = new Set(worktrees.map(({ targetPath }) => targetPath.slice(0, 1).toUpperCase()))
  return [...letters].map((letter) => ({
    letter,
    share: toWindowsWslUncPath(`/mnt/${letter.toLowerCase()}`, distro)
  }))
}

/**
 * A Windows-drive conversion fences its projects from the pause until the next startup rewrites
 * them: a terminal started in between would keep the old worktree id. After the profile rewrite
 * the projects are ordinary again, even while another store retries.
 */
export function withWslDriveUncConversions(
  fence: WslMoveFenceState,
  conversions: readonly (Pick<
    WslDriveUncConversion,
    'phase' | 'distro' | 'repoIds' | 'folderWorkspaceIds' | 'rootPaths'
  > & { mappedDrives?: readonly WslMappedDrive[] })[]
): WslMoveFenceState {
  const pending = conversions.filter((conversion) => conversion.phase === 'prepared')
  if (pending.length === 0) {
    return fence
  }
  const fenced = {
    repoIds: new Set([...fence.fenced.repoIds, ...pending.flatMap((entry) => entry.repoIds)]),
    folderWorkspaceIds: new Set([
      ...fence.fenced.folderWorkspaceIds,
      ...pending.flatMap((entry) => entry.folderWorkspaceIds)
    ])
  }
  const fencedRoots = [
    ...fence.fencedRoots,
    ...pending.map(({ distro, rootPaths, mappedDrives }) => ({
      distro,
      roots: rootPaths.flatMap((root) => comparableWslPath(root, distro, mappedDrives) ?? []),
      ...(mappedDrives && { mappedDrives })
    }))
  ]
  return { ...fence, fenced, fencedRoots }
}

export function wslMoveFenceFromCutovers(
  cutovers: readonly Readonly<WslMoveCutover>[]
): WslMoveFenceState {
  const fenced = { repoIds: new Set<string>(), folderWorkspaceIds: new Set<string>() }
  const hidden = { repoIds: new Set<string>(), folderWorkspaceIds: new Set<string>() }
  const sessionFrozen = { repoIds: new Set<string>(), folderWorkspaceIds: new Set<string>() }
  const sessionSeedPending = { repoIds: new Set<string>(), folderWorkspaceIds: new Set<string>() }
  const hostDistro = {
    repoIds: new Map<string, string>(),
    folderWorkspaceIds: new Map<string, string>()
  }
  const hostMappedDrives = new Map<string, readonly WslMappedDrive[]>()
  const hostHeldAutomations = new Map<string, string>()
  const hostDriveFolders = new Map<string, readonly WslMoveDriveFolder[]>()
  const fencedRoots: WslMoveFencedRoots[] = []
  for (const cutover of cutovers) {
    const index = phaseIndex(cutover.phase)
    const target = index >= HIDDEN_FROM ? hidden : index >= FENCED_FROM ? fenced : null
    if (!target) {
      continue
    }
    addScope(target, cutover)
    if (target === fenced) {
      fencedRoots.push(fencedRootsOf(cutover))
    }
    if (target === hidden) {
      const { distro } = cutover.manifest.source
      const { repoIds, folderWorkspaceIds } = wslMoveCutoverScope(cutover)
      repoIds.forEach((id) => hostDistro.repoIds.set(id, distro))
      folderWorkspaceIds.forEach((id) => hostDistro.folderWorkspaceIds.set(id, distro))
      for (const id of [...repoIds, ...folderWorkspaceIds]) {
        hostMappedDrives.set(id, cutover.mappedDrives ?? [])
      }
      addHostHeldAutomations(hostHeldAutomations, cutover)
      if (index === HIDDEN_FROM && !cutover.rewrittenStores.includes('host-session-seed')) {
        addScope(sessionSeedPending, cutover)
      }
      repoIds.forEach((id) => hostDriveFolders.set(id, cutover.driveFolders ?? []))
    }
    // Keep retained sessions frozen even after the destination commits.
    if (index >= SESSION_FROZEN_FROM) {
      addScope(sessionFrozen, cutover)
    }
  }
  return {
    fenced,
    hidden,
    sessionFrozen,
    sessionSeedPending,
    hostDistro,
    hostMappedDrives,
    hostHeldAutomations,
    hostDriveFolders,
    fencedRoots
  }
}

/**
 * The commit is the host's reply that it holds every carried row (disabled); one that was on here
 * counts only once the host's re-enable is ledgered. A released project's rows are this desktop's again.
 */
function addHostHeldAutomations(
  target: Map<string, string>,
  cutover: Readonly<WslMoveCutover>
): void {
  const pending = new Set(wslMoveAutomationsPending(cutover))
  const scope = wslMoveCutoverScope(cutover)
  for (const automation of cutover.manifest.payload.dormantState?.automations ?? []) {
    const folder = parseWorkspaceKey(automation.workspaceId ?? '')
    if (
      !pending.has(automation.id) &&
      scope.repoIds.includes(getAutomationRunRepoId(automation)) &&
      (folder?.type !== 'folder' || scope.folderWorkspaceIds.includes(folder.folderWorkspaceId))
    ) {
      target.set(automation.id, cutover.manifest.source.distro)
    }
  }
}

function fencedRootsOf(cutover: Readonly<WslMoveCutover>): WslMoveFencedRoots {
  const { distro } = cutover.manifest.source
  const roots = wslMoveScopeRootPaths(cutover.manifest).flatMap(
    (root) => comparableWslPath(root, distro) ?? []
  )
  return cutover.mappedDrives?.length
    ? { distro, roots, mappedDrives: cutover.mappedDrives }
    : { distro, roots }
}

function addScope(
  target: { repoIds: Set<string>; folderWorkspaceIds: Set<string> },
  cutover: Readonly<WslMoveCutover>
): void {
  const { repoIds, folderWorkspaceIds } = wslMoveCutoverScope(cutover)
  for (const id of repoIds) {
    target.repoIds.add(id)
  }
  for (const id of folderWorkspaceIds) {
    target.folderWorkspaceIds.add(id)
  }
}
