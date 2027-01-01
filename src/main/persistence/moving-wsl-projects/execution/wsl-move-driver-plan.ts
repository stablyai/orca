/**
 * Before anything is paused or fenced: the host, the plan (a full or delta move), the export and
 * the terminal gate. The preview shows exactly this; the move re-runs it and starts only if it
 * still passes.
 */
import {
  WSL_MOVE_FINISH_PENDING_DETAIL,
  WSL_MOVE_HOST_DISTRO_ID_UNPROVEN_DETAIL,
  WSL_MOVE_HOST_LAUNCH_UNPROVEN_DETAIL,
  WSL_MOVE_HOST_NOT_WSL_LAUNCHED_DETAIL,
  type WslMoveDroppedProject,
  type WslMoveRefusal,
  type WslMoveRequest
} from '#shared/wsl-move/wsl-move-driver-types'
import { WSL_MOVE_CUTOVER_PHASES, wslMoveJournalKey } from '#shared/wsl-move/wsl-move-cutover'
import { wslHostsAcceptNewWork } from '../../../wsl/host-lifecycle/wsl-host-gate'
import { wslHostFailureReason } from '../../../wsl/host-lifecycle/setup-failures/wsl-host-failure-reason'
import type { WslMappedDrive } from '#shared/wsl-move/wsl-mapped-drive-paths'
import {
  journaledWslMoveDrives,
  readWslMoveSourceDrives,
  wslMoveStartDriveRefusal,
  wslMoveStartDroppedProjects
} from './wsl-move-driver-source-drives'
import { listWslMoveCutoverChain } from '../cutover-recovery/wsl-move-cutover-journal'

import { type WslMovePlan, planWslMove } from '../manifest-scope/wsl-move-delta-plan'
import {
  readWslMoveDriveWorkspaces,
  settledWslMoveDrivePaths
} from '../manifest-scope/wsl-move-drive-workspaces'
import { readWslMoveMissingFolders } from '../manifest-scope/wsl-move-missing-folders'
import { pendingWslMoveDesktopRewriteStores } from '../desktop-state/wsl-move-desktop-rewrite-stores'
import { refuseForTextEarlierMoveWaitsFor } from './wsl-move-driver-unkept-text'
import type { WslMoveDriverDeps, WslMoveHost, WslMoveTerminalScope } from './wsl-move-driver-ports'
import type { WslMoveManifestExport } from '../manifest-scope/wsl-move-manifest-export'
import { refusal } from './wsl-move-driver-plan-export'
import { exportWslMoveWithReadableHistory } from './wsl-move-driver-unreadable-history'
import { wslMoveHostReadiness } from '../quiescence/wsl-move-preflight'
import { resetForUnregisteredDistro } from './wsl-move-driver-unregistered-reset'
import { settleWslMoveOwedHostAborts } from '../cutover-recovery/wsl-move-owed-host-aborts'
import { resetWslMoveToZero } from '../cutover-recovery/wsl-move-reset'
import type { WslMoveGateBlocker } from '../quiescence/wsl-move-terminal-gate'
import { assessWslMoveScopeTerminals } from '../quiescence/wsl-move-scope-gate'

export type WslMovePrepared = {
  host: WslMoveHost
  plan: WslMovePlan
  exported: WslMoveManifestExport
  scope: WslMoveTerminalScope
  /** What the plan settled about workspaces on a Windows drive; tabs opened since must not be lost. */
  settledDrivePaths?: ReadonlyMap<string, readonly string[]>
  blockers: WslMoveGateBlocker[]
  /** A whole-distro start's previewed projects left because their drive now points elsewhere. */
  droppedForDrives?: WslMoveDroppedProject[]
}

/**
 * A move a crash or a lost host left short of commit (e.g. `blobs-transferred` with no host to
 * ask at startup) keeps its projects fenced. With the host connected now, #29825's reset decides
 * it: back to zero, or forward to the rewrite when the host committed. Only an answer it cannot
 * get keeps the fence, and the new move waits.
 */
/**
 * How a settle that finds the host committed finishes on this desktop: now (a move the user
 * started reloads the window), or at the next start (an automatic step never reloads it).
 */
export type WslMoveInterruptedSettle = 'finish-now' | 'finish-at-restart'

export async function settleInterruptedWslMove(
  deps: WslMoveDriverDeps,
  host: WslMoveHost,
  request: WslMoveRequest,
  settle: WslMoveInterruptedSettle
): Promise<WslMoveRefusal | null> {
  const journalKey = wslMoveJournalKey(request.distro)
  // Before this move stages: a leftover stage of an earlier reset would refuse it.
  await settleWslMoveOwedHostAborts(deps.userDataPath, journalKey, host.catalog)
  const head = listWslMoveCutoverChain(deps.userDataPath, journalKey).at(-1)
  if (!head) {
    return null
  }
  if (head.phase === 'destination-committed') {
    // Committed, its desktop rewrite still owed (e.g. an automatic settle left it for a restart).
    return finishCommittedOnDesktop(deps, request.distro, settle)
  }
  if (
    WSL_MOVE_CUTOVER_PHASES.indexOf(head.phase) >
    WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  ) {
    return null
  }
  const reset = await resetWslMoveToZero(
    { userDataPath: deps.userDataPath, destination: host.catalog, now: deps.now },
    head.migrationId
  )
  if (reset.outcome === 'unverifiable') {
    return refusal('wsl_move_already_in_flight', { detail: reset.reason })
  }
  if (reset.outcome === 'committed') {
    return finishCommittedOnDesktop(deps, request.distro, settle)
  }
  return null
}

/** The desktop half of a committed earlier move: now, or the next start's pass before any window. */
async function finishCommittedOnDesktop(
  deps: WslMoveDriverDeps,
  distro: string,
  settle: WslMoveInterruptedSettle
): Promise<WslMoveRefusal> {
  if (settle === 'finish-at-restart') {
    // The rewrite reloads the window past its unload veto; an automatic step never does that.
    return refusal('wsl_move_finished_earlier_move', {
      detail: WSL_MOVE_FINISH_PENDING_DETAIL
    })
  }
  await deps.finishOnDesktop().catch((error: unknown) => {
    console.warn('[wsl-move] Finishing an interrupted move on this desktop paused:', error)
  })
  const head = listWslMoveCutoverChain(deps.userDataPath, wslMoveJournalKey(distro)).at(-1)
  const pending = pendingWslMoveDesktopRewriteStores(head?.rewrittenStores ?? []).filter(
    ({ side }) => side === 'main'
  )
  if (head?.phase !== 'destination-committed' || pending.length === 0) {
    // The window must reload before another move starts under it.
    return refusal('wsl_move_finished_earlier_move')
  }
  // A reload cannot finish these; only a later pass can.
  const windowsWait = pending.some((store) => store.side === 'main' && store.windowState)
  const waitsForText = windowsWait ? await refuseForTextEarlierMoveWaitsFor() : null
  return waitsForText ?? refusal('wsl_move_already_in_flight')
}

const DISTRO_UNREGISTERED = {
  detail: 'distro_unregistered',
  hostFailure: 'distro_missing'
} as const

/** The distro's host, connected and able to take a move; `resetIfUnregistered`: an earlier move whose distro is gone resets. */
export async function connectWslMoveHost(
  deps: WslMoveDriverDeps,
  request: WslMoveRequest,
  resetIfUnregistered: boolean
): Promise<WslMoveHost | WslMoveRefusal> {
  let host: WslMoveHost | 'no-answer' | null
  try {
    host = await deps.connectHost(request.distro)
  } catch (error) {
    // A kept host record whose distro is gone fails its connect rather than answering null.
    if (resetIfUnregistered && (await resetForUnregisteredDistro(deps, request))) {
      return refusal('wsl_move_host_unavailable', DISTRO_UNREGISTERED)
    }
    // Nothing is recorded yet, so a host that will not connect is the user's to fix, not a failure.
    console.warn('[wsl-move] The host did not connect:', error)
    return refusal('wsl_move_host_unavailable', {
      detail: 'connect_failed',
      hostFailure: wslHostFailureReason(error),
      ...(error instanceof Error ? { message: error.message } : {})
    })
  }
  if (!host || host === 'no-answer') {
    if (resetIfUnregistered && (await resetForUnregisteredDistro(deps, request))) {
      return refusal('wsl_move_host_unavailable', DISTRO_UNREGISTERED)
    }
    return refusal('wsl_move_host_unavailable', { hostFailure: host ? 'no_answer' : 'no_host' })
  }
  if (wslMoveHostReadiness(host.capabilities) !== 'ready') {
    // An up-to-date server lacking the capability was started outside WSL hosts (#43632).
    return refusal(
      'wsl_move_host_update_required',
      host.serverState === 'restart-offered'
        ? { detail: WSL_MOVE_HOST_NOT_WSL_LAUNCHED_DETAIL }
        : host.serverState === 'current'
          ? { detail: WSL_MOVE_HOST_LAUNCH_UNPROVEN_DETAIL }
          : {}
    )
  }
  return host
}

/** Every move passes here before its host connects, before it waits for starting terminals and right before it pauses anything. */
export async function refuseOtherDistro(
  deps: Pick<WslMoveDriverDeps, 'checkDistro'>,
  distro: string
): Promise<WslMoveRefusal | null> {
  const verdict = await deps.checkDistro(distro).catch(() => 'unknown' as const)
  return verdict === 'replaced'
    ? refusal('wsl_move_distro_replaced')
    : verdict === 'unknown'
      ? refusal('wsl_move_distro_unverified')
      : null
}

export async function prepareWslMove(
  deps: WslMoveDriverDeps,
  request: WslMoveRequest,
  migrationId: string,
  startedAt: Date,
  /** Settle an earlier move of the distro an interruption left short of commit; false leaves it. */
  settleInterrupted: WslMoveInterruptedSettle | false = false,
  /** At start: the mapped drives the preview showed, which must still hold. Null for a preview. */
  expectedMappedDrives: readonly WslMappedDrive[] | null = null
): Promise<WslMovePrepared | WslMoveRefusal> {
  // Every new move, dialog or automatic, stops once a block is learned, even mid-run.
  if (!wslHostsAcceptNewWork()) {
    return refusal('wsl_move_unavailable')
  }
  // Before the connect, which may install Orca's server in the distro.
  const otherDistro = await refuseOtherDistro(deps, request.distro)
  if (otherDistro) {
    return otherDistro
  }
  const host = await connectWslMoveHost(deps, request, settleInterrupted !== false)
  if ('outcome' in host) {
    return host
  }
  const unsettled = settleInterrupted
    ? await settleInterruptedWslMove(deps, host, request, settleInterrupted)
    : null
  if (unsettled) {
    return unsettled
  }
  // Able, yet its row offers a restart: it would refuse the manifest, after every terminal was paused.
  if (host.serverState === 'restart-offered') {
    return refusal('wsl_move_host_update_required', {
      detail: WSL_MOVE_HOST_DISTRO_ID_UNPROVEN_DETAIL
    })
  }
  const selection =
    request.repoIds || request.folderWorkspaceIds
      ? { repoIds: request.repoIds ?? [], folderWorkspaceIds: request.folderWorkspaceIds ?? [] }
      : undefined
  const catalog = deps.readCatalog()
  const drives = await readWslMoveSourceDrives(deps, catalog, request)
  const driveWorkspaces = await readWslMoveDriveWorkspaces(
    deps.driveWorkspaces,
    selection ? catalog.repos.filter((repo) => selection.repoIds.includes(repo.id)) : catalog.repos,
    () => catalog.savedTabs,
    request.distro,
    drives.mappedDrives
  )
  const planned = planWslMove(
    deps.userDataPath,
    catalog,
    request.distro,
    await host.readHolding(),
    selection,
    drives,
    driveWorkspaces,
    await readWslMoveMissingFolders(deps, catalog, request.distro, host, drives)
  )
  if (planned.outcome === 'refused') {
    // A picked project whose drive moved since the preview is a changed scope, not "nothing new".
    const changed =
      expectedMappedDrives &&
      wslMoveStartDriveRefusal(catalog, request, drives, [], expectedMappedDrives)
    return (
      changed ||
      refusal(planned.code, {
        ...(planned.refused?.length ? { refused: planned.refused } : {}),
        ...(planned.heldByHost?.length ? { heldByHost: planned.heldByHost } : {})
      })
    )
  }
  // A delta goes to the host its chain already moved into; another host would split the projects.
  const { destinationEnvironmentId } = planned.plan
  if (destinationEnvironmentId && destinationEnvironmentId !== host.environmentId) {
    return refusal('wsl_move_host_unavailable', {
      detail: 'destination_changed',
      hostFailure: 'destination_changed'
    })
  }
  const ready = await exportWslMoveWithReadableHistory(deps, {
    plan: planned.plan,
    driveWorkspaces,
    host,
    migrationId,
    startedAt,
    request
  })
  if ('outcome' in ready) {
    return ready
  }
  const { exported } = ready
  const plan = {
    ...ready.plan,
    mappedDrives: journaledWslMoveDrives(drives.mappedDrives, exported.mappedDriveLetters)
  }
  const changedDrives =
    expectedMappedDrives &&
    wslMoveStartDriveRefusal(
      catalog,
      request,
      drives,
      plan.mappedDrives ?? [],
      expectedMappedDrives
    )
  if (changedDrives) {
    return changedDrives
  }
  const droppedForDrives = expectedMappedDrives
    ? wslMoveStartDroppedProjects(catalog, request, drives.mappedDrives, expectedMappedDrives, plan)
    : []
  const scope: WslMoveTerminalScope = {
    workspaceIds: exported.workspaceIds,
    workspaceKeys: new Set(exported.workspaceKeys)
  }
  const gate = await assessWslMoveScopeTerminals(deps, scope, exported)
  return {
    host,
    plan,
    exported,
    scope,
    settledDrivePaths: settledWslMoveDrivePaths(driveWorkspaces),
    blockers: gate.verdict === 'blocked' ? gate.blockers : [],
    ...(droppedForDrives.length > 0 ? { droppedForDrives } : {})
  }
}
