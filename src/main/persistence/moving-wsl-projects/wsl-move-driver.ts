/**
 * The move driver: one "move projects to the WSL host" run, end to end (mover design, 3.3 and 4.4).
 *
 * Plan and gate, then Sleep the scope, export the slept state and journal it (`prepared`), fence
 * and prove every terminal exited (`quiesced`, with the restore hints), re-export to prove nothing
 * changed under the fence, then stage, send, and commit only from `blobs-transferred`. Any failure
 * resets to zero through #29825's `resetWslMoveToZero`, which also carries a commit that landed
 * forward. After commit the desktop rewrite runs; retention follows on the journal change.
 *
 * Sleep runs before the export because the journal binds the manifest at `prepared` and never
 * rebinds it: a manifest taken before Sleep would carry scrollback Sleep then rewrites.
 */
import { wslMoveErrorCode } from '#shared/wsl-move/wsl-move-error-code'
import { wslMoveHostErrorCode } from '#shared/wsl-move/wsl-move-reset-detail'
import type { WslMoveRequest, WslMoveResult } from '#shared/wsl-move/wsl-move-driver-types'
import {
  wslMoveRewriteDrives,
  type WslMoveCutover,
  type WslMoveFocusBeforePause
} from '#shared/wsl-move/wsl-move-cutover'
import { errorMessage } from '#shared/errors/error-message'
import {
  removeWslMoveCutover,
  writeWslMoveCutover
} from './cutover-recovery/wsl-move-cutover-journal'
import { journalSleptWslMove, sleptHistoryRefusal } from './execution/wsl-move-driver-journal'
import { unlistedWslMoveWorkspacesCheck } from './execution/wsl-move-unlisted-workspaces'
import { withWslMoveLeftOnSource } from './execution/wsl-move-driver-left-on-source'
import type { WslMoveDriverDeps, WslMoveHost } from './execution/wsl-move-driver-ports'
import {
  readSleptScrollback,
  daemonHistoryLeafOf,
  type WslMoveSleptScrollback
} from './terminal-state/wsl-move-slept-scrollback'
import { reportWslMoveRunEnd, wslMoveFocusInScope } from './execution/wsl-move-driver-run-end'
import { wslMoveQuiesceRefusal } from './quiescence/wsl-move-pause-refusal'
import {
  prepareWslMove,
  refuseOtherDistro,
  type WslMovePrepared
} from './execution/wsl-move-driver-plan'
import {
  exportRequestOf,
  isWslMoveScopeChanged,
  refusal
} from './execution/wsl-move-driver-plan-export'
import {
  advanceWslMove,
  collectWslMoveBlobs,
  commitWslMove,
  sendWslMoveBlobs,
  stageWslMove,
  wslMoveCopyBytes
} from './execution/wsl-move-driver-transfer'
import { proveStillExited, WslMoveStop } from './execution/wsl-move-driver-exit-recheck'
import { refuseForUnkeptText } from './execution/wsl-move-driver-unkept-text'
import { saveWindowsBeforeCommit } from './execution/wsl-move-driver-window-save'
import { stopIfWslMoveChanged } from './execution/wsl-move-driver-unchanged'
import { pauseWslMoveScope } from './execution/wsl-move-driver-pause'
import { quiesceWslMove } from './quiescence/wsl-move-quiesce'
import { wslMoveHostDropDetails } from './execution/wsl-move-host-drop'
import { finishWslMove as finish } from './execution/wsl-move-driver-finish'
import { resetWslMoveToZero } from './cutover-recovery/wsl-move-reset'
import {
  claimWslMoveRun,
  releaseWslMoveRun,
  wslMoveClaimRefusal,
  type RunningWslMove
} from './orchestration/wsl-move-running-moves'
import {
  holdWslMoveWindowWritesForCommit,
  settleWslMoveWindowWriteHoldForCommit,
  unlockWslMoveWindowsWithoutCommit
} from './quiescence/wsl-move-window-write-hold'

import { runAsWslBridgeMove } from '../../wsl/host-lifecycle/wsl-bridge-offline'

export async function moveProjectsToWslHost(
  deps: WslMoveDriverDeps,
  request: WslMoveRequest
): Promise<WslMoveResult> {
  const running = claimWslMoveRun(request.distro)
  if (!running) {
    return refusal(wslMoveClaimRefusal(request.distro))
  }
  const migrationId = deps.newMigrationId()
  running.migrationId = migrationId
  let pausedFocus: WslMoveFocusBeforePause | null = null
  const afterMove: { checkUnlisted?: () => Promise<string[]> } = {}
  // Anything unforeseen: back to zero without the host, which never resets a possible commit.
  // The run may read a bridge project that is offline: moving it is the way out.
  const result = await runAsWslBridgeMove(() =>
    reportWslMoveRunEnd(
      deps,
      request.distro,
      (tracked) =>
        runMove(tracked, request, migrationId, running, (focus, prepared) => {
          pausedFocus = focus
          afterMove.checkUnlisted = unlistedWslMoveWorkspacesCheck(tracked, prepared)
        })
          .catch((error: unknown) =>
            putBack(tracked, null, migrationId, errorMessage(error), {
              distro: request.distro,
              error
            })
          )
          .finally(() => {
            releaseWslMoveRun(request.distro, running)
            // Committed runs settled it in `finish`; any other end leaves the window as it was.
            settleWslMoveWindowWriteHoldForCommit(migrationId, false)
          }),
      () => pausedFocus
    )
  )
  if (result.outcome === 'moved' && afterMove.checkUnlisted) {
    // Not awaited: the projects are usable, and the result must not wait for it.
    void runAsWslBridgeMove(afterMove.checkUnlisted).then((names) => {
      if (names.length > 0) {
        deps.noteUnlistedWorkspaces?.(request.distro, names)
      }
    })
  }
  return result
}

async function runMove(
  deps: WslMoveDriverDeps,
  request: WslMoveRequest,
  migrationId: string,
  running: RunningWslMove,
  onPausing: (focus: WslMoveFocusBeforePause | null, prepared: WslMovePrepared) => void = () => {}
): Promise<WslMoveResult> {
  const { signal } = running.controller
  const { distro } = request
  deps.progress({ distro, step: 'preparing' })
  const startedAt = deps.now()
  // The start re-reads the mapped drives and refuses if they moved since the preview showed them.
  const prepared = await prepareWslMove(
    deps,
    request,
    migrationId,
    startedAt,
    'finish-now',
    request.mappedDrives ?? []
  )
  if ('outcome' in prepared) {
    return prepared
  }
  if (prepared.blockers.length > 0) {
    return refusal('wsl_move_terminals_blocked', { blockers: prepared.blockers })
  }
  const unkeptText = await refuseForUnkeptText()
  if (unkeptText) {
    return unkeptText
  }
  const { host, scope } = prepared
  running.workspaceKeys = scope.workspaceKeys
  const distroBeforeWait = await refuseOtherDistro(deps, distro)
  if (distroBeforeWait) {
    return distroBeforeWait
  }
  const starting = (await deps.settleTerminalStarts?.(scope.workspaceIds, distro)) ?? []
  if (starting.length > 0) {
    return refusal('wsl_move_terminals_blocked', {
      detail: 'terminals-starting',
      blockers: [
        {
          kind: 'unverifiable',
          ids: starting,
          actions: ['wait'],
          causes: Object.fromEntries(starting.map((id) => [id, 'starting' as const]))
        }
      ]
    })
  }
  // The wait can take 20 s.
  const otherDistro = await refuseOtherDistro(deps, distro)
  if (otherDistro) {
    return otherDistro
  }
  // Asked only while not cancelled, and a cancel during the question still counts.
  if (signal.aborted || (await deps.mayPause?.()) === false || signal.aborted) {
    return refusal('wsl_move_cancelled')
  }
  deps.progress({ distro, step: 'pausing-terminals', migrationId })
  // Before the pause: sleeping the active workspace clears the focus the rewrite moves to the host.
  const focusBeforePause = deps.sessionFocus()
  onPausing(wslMoveFocusInScope(focusBeforePause, scope.workspaceIds), prepared)
  const paused = await pauseWslMoveScope(deps, scope, request.sleptPanes)
  if ('outcome' in paused) {
    return paused
  }
  const { panes } = paused
  const slept = await readSleptScrollback(
    deps,
    panes,
    distro,
    migrationId,
    scope.workspaceIds,
    request.sleptPanes,
    wslMoveRewriteDrives(prepared.plan)
  )
  try {
    const journaled = await journalSleptWslMove(
      deps,
      prepared,
      migrationId,
      startedAt,
      slept,
      focusBeforePause
    )
    if ('outcome' in journaled) {
      return journaled
    }
    const quiesced = await quiesceWslMove(
      journaled,
      { workspaceIds: scope.workspaceIds, workspaceKeys: scope.workspaceKeys, panes },
      {
        ...deps.quiesce,
        gateInputs: () => deps.gateInputs(scope),
        listPanes: () => deps.listPanes(scope),
        writeCutover: (cutover) => writeWslMoveCutover(deps.userDataPath, cutover),
        removeCutover: (id) => removeWslMoveCutover(deps.userDataPath, id),
        now: deps.now
      }
    )
    if (quiesced.outcome === 'refused') {
      // A refusal before the fence leaves the `prepared` record; nothing reached the host.
      await resetWslMoveToZero(
        { userDataPath: deps.userDataPath, destination: null },
        migrationId
      ).catch(() => {})
      if (!quiesced.fenceLifted) {
        return await putBack(deps, host, migrationId, `pause:${quiesced.reason}`)
      }
      return wslMoveQuiesceRefusal(quiesced)
    }
    const result = await moveQuiesced(deps, host, quiesced.cutover, prepared, running, slept).catch(
      (error: unknown) => putBack(deps, host, migrationId, errorMessage(error), { distro, error })
    )
    // The projects this start left say why in the result: an automatic move has no dialog.
    return withWslMoveLeftOnSource(result, prepared)
  } finally {
    slept.dispose()
  }
}

async function moveQuiesced(
  deps: WslMoveDriverDeps,
  host: WslMoveHost,
  quiesced: WslMoveCutover,
  prepared: WslMovePrepared,
  running: RunningWslMove,
  slept: WslMoveSleptScrollback
): Promise<WslMoveResult> {
  const { signal } = running.controller
  const { distro } = prepared.plan
  const { migrationId } = quiesced
  const stopIfCancelled = (): void => {
    if (signal.aborted) {
      throw new WslMoveStop('wsl_move_cancelled')
    }
  }
  // Until the fence, a paused tab could be opened, print more and be paused again.
  await slept.rereadChanged()
  if (slept.problems.length > 0) {
    throw new WslMoveStop('wsl_move_export_incomplete', sleptHistoryRefusal(slept.problems))
  }
  // Under the fence: the same export must still come out, or something in scope changed.
  const startedAt = new Date(quiesced.startedAt)
  let again: ReturnType<WslMoveDriverDeps['exportManifest']>
  try {
    again = deps.exportManifest(
      exportRequestOf(prepared, migrationId, startedAt, daemonHistoryLeafOf(slept))
    )
  } catch (error) {
    throw isWslMoveScopeChanged(error) ? new WslMoveStop('wsl_move_scope_changed') : error
  }
  stopIfWslMoveChanged(quiesced, again)
  stopIfCancelled()
  deps.progress({ distro, step: 'copying', migrationId, phase: quiesced.phase })
  const staged = await stageWslMove(deps, host, quiesced)
  stopIfCancelled()
  const blobs = await collectWslMoveBlobs(deps, quiesced, again, slept)
  const { snapshotBytes, bytesTotal } = wslMoveCopyBytes(quiesced, blobs.descriptors)
  deps.progress({
    distro,
    step: 'copying',
    migrationId,
    phase: staged.phase,
    bytesSent: snapshotBytes,
    bytesTotal
  })
  await sendWslMoveBlobs(host, staged, blobs)
  stopIfCancelled()
  await saveWindowsBeforeCommit(migrationId)
  // Still short of `blobs-transferred`: no commit can exist yet, so a refusal here always resets.
  await proveStillExited(deps, quiesced, prepared)
  stopIfCancelled()
  // Before `blobs-transferred`, so a failed write resets without the host's answer.
  deps.keepUnsavedEdits(staged)
  const transferred = advanceWslMove(deps, staged, 'blobs-transferred')
  deps.progress({
    distro,
    step: 'copying',
    migrationId,
    phase: transferred.phase,
    bytesSent: bytesTotal,
    bytesTotal
  })
  // From here a cancel can no longer be honoured: the host may commit whatever this run sees.
  running.commitRequested = true
  // The host publishes the moved projects at commit; an open window must not save its view of them.
  holdWslMoveWindowWritesForCommit(migrationId)
  deps.progress({ distro, step: 'switching', migrationId, phase: transferred.phase })
  const committed = await commitWslMove(deps, host, transferred, blobs.descriptors)
  return finish(deps, distro, committed.migrationId)
}

/** Back to zero, or forward when the host proves it committed; never a guess. */
async function putBack(
  deps: WslMoveDriverDeps,
  host: WslMoveHost | null,
  migrationId: string,
  detail: string,
  failure?: { distro: string; error: unknown }
): Promise<WslMoveResult> {
  const cause = failure?.error
  // Before the reset, whose own calls to the host may fail for another reason.
  const dropped = failure && wslMoveHostDropDetails(failure.distro, cause)
  const failed = {
    migrationId,
    errorCode: wslMoveErrorCode(cause),
    ...wslMoveHostErrorCode(cause),
    ...dropped
  }
  unlockWslMoveWindowsWithoutCommit(migrationId)
  let reset: Awaited<ReturnType<typeof resetWslMoveToZero>>
  try {
    reset = await resetWslMoveToZero(
      { userDataPath: deps.userDataPath, destination: host?.catalog ?? null, now: deps.now },
      migrationId
    )
  } catch (error) {
    return { outcome: 'waiting-for-host', ...failed, detail: `${detail}; ${errorMessage(error)}` }
  }
  if (reset.outcome === 'committed') {
    return finish(deps, reset.cutover.manifest.source.distro, migrationId)
  }
  if (reset.outcome === 'unverifiable') {
    return { outcome: 'waiting-for-host', ...failed, detail: `${detail}; ${reset.reason}` }
  }
  if (detail === 'wsl_move_cancelled') {
    return refusal(detail, { afterPause: true })
  }
  if (cause instanceof WslMoveStop && cause.refusal) {
    return cause.refusal
  }
  if (detail === 'wsl_move_scope_changed') {
    return refusal(detail)
  }
  return { outcome: 'reset', ...failed, detail }
}
