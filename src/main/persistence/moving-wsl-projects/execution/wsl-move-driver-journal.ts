/**
 * The driver's first durable step: export the slept scope and journal it as `prepared`. Nothing has
 * reached the host yet, so every failure here is a refusal with its reason, never a put-back.
 */
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'
import type { WslMoveCutover, WslMoveFocusBeforePause } from '#shared/wsl-move/wsl-move-cutover'
import { errorMessage } from '#shared/errors/error-message'
import { wslMoveErrorCode } from '#shared/wsl-move/wsl-move-error-code'
import { journalWslMove } from '../manifest-scope/wsl-move-delta-plan'
import { hasUnsettledWslMoveDriveTabs } from '../manifest-scope/wsl-move-drive-workspaces'
import type { WslMoveDriverDeps } from './wsl-move-driver-ports'
import type { WslMovePrepared } from './wsl-move-driver-plan'
import {
  exportRequestOf,
  isWslMoveScopeChanged,
  manifestTooLargeRefusal,
  refusal
} from './wsl-move-driver-plan-export'
import { resetWslMoveToZero } from '../cutover-recovery/wsl-move-reset'
import { wslMoveInFlightAutomationBlockers } from '../quiescence/wsl-move-in-flight-automations'
import {
  daemonHistoryLeafOf,
  type WslMoveSleptScrollback
} from '../terminal-state/wsl-move-slept-scrollback'

// The move's plain errors start with their code; what follows can hold paths.
const CODE_BEFORE_TEXT = /^[a-z]+_\w+(?=[:\s]|$)/u

export function sleptHistoryRefusal(problems: WslMoveSleptScrollback['problems']): WslMoveRefusal {
  return refusal('wsl_move_export_incomplete', {
    exportReason: problems[0].exportReason,
    reasons: problems.map(({ text }) => text)
  })
}

export async function journalSleptWslMove(
  deps: Pick<WslMoveDriverDeps, 'exportManifest' | 'userDataPath' | 'initiator' | 'readCatalog'>,
  prepared: WslMovePrepared,
  migrationId: string,
  startedAt: Date,
  slept: WslMoveSleptScrollback,
  /** The local focus read before the pause cleared it. */
  focusBeforePause?: WslMoveFocusBeforePause
): Promise<WslMoveCutover | WslMoveRefusal> {
  if (slept.problems.length > 0) {
    return sleptHistoryRefusal(slept.problems)
  }
  try {
    // The slept state, which the session freeze then holds for the rest of the move.
    const exported = deps.exportManifest(
      exportRequestOf(prepared, migrationId, startedAt, daemonHistoryLeafOf(slept))
    )
    const { distro, repoIds, mappedDrives = [] } = prepared.plan
    const { savedTabs } = deps.readCatalog()
    if (
      hasUnsettledWslMoveDriveTabs(
        savedTabs,
        distro,
        mappedDrives,
        repoIds,
        prepared.settledDrivePaths
      )
    ) {
      // Opened since the plan, which never checked that the host lists it: the next one does.
      return refusal('wsl_move_scope_changed')
    }
    if (exported.blockers.length > 0) {
      return refusal('wsl_move_export_incomplete', {
        exportReason: 'changed_after_pause',
        reasons: [...exported.blockers]
      })
    }
    // A run that started since the gate: wait for it, as the gate would have.
    const running = wslMoveInFlightAutomationBlockers(exported)
    if (running.length > 0) {
      return refusal('wsl_move_terminals_blocked', { blockers: running })
    }
    return journalWslMove({
      userDataPath: deps.userDataPath,
      plan: prepared.plan,
      manifest: exported.manifest,
      destinationName: prepared.host.name,
      automationsToReenable: exported.automationsToReenable,
      initiator: deps.initiator,
      ...(focusBeforePause ? { focusBeforePause } : {}),
      now: () => startedAt
    })
  } catch (error) {
    // A write that landed before it threw would leave a record no host ever saw: drop it.
    await resetWslMoveToZero(
      { userDataPath: deps.userDataPath, destination: null },
      migrationId
    ).catch(() => {})
    const tooLarge = manifestTooLargeRefusal(error)
    if (tooLarge) {
      return tooLarge
    }
    const message = errorMessage(error)
    if (message === 'wsl_move_already_in_flight') {
      return refusal('wsl_move_already_in_flight')
    }
    if (isWslMoveScopeChanged(error)) {
      return refusal('wsl_move_scope_changed')
    }
    console.warn('[wsl-move] Could not prepare the move:', error)
    return refusal('wsl_move_export_incomplete', {
      exportReason: 'export_failed',
      errorCode: wslMoveErrorCode(error) ?? CODE_BEFORE_TEXT.exec(message)?.[0] ?? 'Error',
      reasons: [`Orca could not prepare these projects' saved state (${message}).`]
    })
  }
}
