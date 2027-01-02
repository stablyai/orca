/** The words of a distro's move status line; null where the line shows nothing. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  WslMoveNewHostFailure,
  WslMoveOrchestratorRecord,
  WslMoveOrchestratorState
} from '#shared/wsl-move/wsl-move-orchestrator-types'
import { wslMovePausedNextStep, wslMovePausedReason } from './wsl-move-paused-copy'
import { wslFailureWithoutCommand } from './wsl-failure-reason'
import {
  isWslMoveFailingRepeatedly,
  wslMoveFailureReason,
  wslMoveOpenAtLastTry
} from './wsl-move-failing-tries'

export type WslMoveOrchestratorLine =
  | { kind: 'deferred'; text: string }
  /** A move waits for its host or its next try; `detail`: why the last try failed. */
  | { kind: 'waiting'; text: string; detail?: string }
  | { kind: 'stuck'; text: string }
  | { kind: 'declined'; text: string }
  | { kind: 'paused'; text: string }
  /** The distro is gone (Remove), or replaced or restored (Move to its host, or Remove). */
  | { kind: 'distro-gone'; text: string }
  | { kind: 'distro-replaced'; text: string }

type WslMoveBackoff = Extract<WslMoveOrchestratorState, { kind: 'backoff' }>

export type WslMoveLineHost = {
  connection: 'connected' | 'connecting' | 'off'
  connectOnLaunch: boolean
  /** Why it is not connected, in the user's language; null when the row already says it. */
  failure?: string | null
  /** A move would still take a project: without one, Orca's own failed tries concern nobody. */
  hasMovableProjects?: boolean
}

export function wslMoveOrchestratorLine(
  record: WslMoveOrchestratorRecord | undefined,
  t: Translate = translate,
  /** The distro's host, where the line shows on its row. */
  host?: WslMoveLineHost
): WslMoveOrchestratorLine | null {
  const state = record?.state
  if (!record || !state) {
    return null
  }
  const waiting = host ? waitingLine(record, host, t) : null
  if (waiting) {
    // The row's status shows the connecting; the move goes on by itself after it.
    return host?.connection === 'connecting' ? null : waiting
  }
  switch (state.kind) {
    case 'deferred':
      return {
        kind: 'deferred',
        text: t(
          'wslMove.orchestrator.deferred',
          'Finishing your move to the {{distro}} host: some terminals or chats are still busy.',
          { distro: record.distro }
        )
      }
    case 'distro-gone':
      return {
        kind: 'distro-gone',
        text: t(
          'wslMove.orchestrator.distroGone',
          "{{distro}} isn't installed any more, so projects moved to its host can't open. Remove the host to remove them from Orca, or install {{distro}} again to move to its new host.",
          { distro: record.distro }
        )
      }
    case 'distro-replaced':
      return { kind: 'distro-replaced', text: distroReplacedText(state, record.distro, t) }
    case 'parked':
      return parkedLine(state, record.distro, t)
    case 'idle':
    case 'pending':
    case 'moving':
    case 'waiting-for-host':
    case 'backoff':
    case 'done':
      break
  }
  return null
}

/** Why the user's Move to the new distro's host stopped; before any Move, what to choose. */
function distroReplacedText(
  state: Extract<WslMoveOrchestratorState, { kind: 'distro-replaced' }>,
  distro: string,
  t: Translate
): string {
  if (state.error) {
    return t(
      'wslMove.orchestrator.distroReplacedConnectFailed',
      "Couldn't connect to the {{distro}} host: {{error}}",
      { distro, error: state.error }
    )
  }
  if (state.failed) {
    return newHostFailureText(state.failed, distro, t)
  }
  if (state.unreachable) {
    return t(
      'wslMove.orchestrator.distroReplacedUnreachable',
      "Couldn't reach {{distro}}. Start it, then choose Move to host again.",
      { distro }
    )
  }
  return t(
    'wslMove.orchestrator.distroReplacedOrImported',
    '{{distro}} was replaced, restored or imported again since Orca last used it. If it is the distro you want, choose Move to host and your projects go on there. If not, remove the host from Orca. Nothing in the distro is deleted.',
    { distro }
  )
}

function parkedLine(
  state: Extract<WslMoveOrchestratorState, { kind: 'parked' }>,
  distro: string,
  t: Translate
): WslMoveOrchestratorLine | null {
  switch (state.reason) {
    case 'stuck':
      // Never "failed": the projects moved; only an earlier move's settling did not finish.
      return { kind: 'stuck', text: earlierMoveSettlingText(distro, t) }
    case 'declined':
      // A removed host has no row to show this on; re-adding it clears the decline. "Don't ask
      // again" is a choice the user just made, and the row's own Move still offers the move.
      if (state.cause === 'removed' || state.cause === 'not-asked') {
        return null
      }
      return state.stateLost
        ? {
            kind: 'declined',
            text: t(
              'wslMove.orchestrator.stateLost',
              "Orca lost your earlier choice for {{distro}}, so it won't move these projects on its own.",
              { distro }
            )
          }
        : {
            kind: 'declined',
            text: t(
              'wslMove.orchestrator.declined',
              'Moving is paused because you brought these projects back to this computer.'
            )
          }
    case 'export-incomplete':
    case 'manifest-too-large':
    case 'host-update-required':
    case 'attempts-exhausted':
      return {
        kind: 'paused',
        text: [
          t(
            'wslMove.orchestrator.paused',
            'Moving projects to the {{distro}} host is paused: {{reason}}.',
            { distro, reason: wslMovePausedReason(state.reason, t) }
          ),
          ...wslMovePausedNextStep(state.reason, distro, t),
          ...(state.openTerminals?.length
            ? [wslMoveOpenAtLastTry(state.openTerminals, state.openTerminalsMore, t)]
            : [])
        ].join(' ')
      }
    case 'path-conflict':
      return {
        kind: 'paused',
        text: state.conflictPath
          ? t(
              'wslMove.orchestrator.pathConflict',
              'Moving projects to the {{distro}} host is paused: {{path}} is already on the host as a different project. Remove one of them, then Check again.',
              { distro, path: shortPath(state.conflictPath) }
            )
          : t(
              'wslMove.orchestrator.pathConflictUnnamed',
              'Moving projects to the {{distro}} host is paused: a project is already on the host as a different project. Remove one of them, then Check again.',
              { distro }
            )
      }
    case 'finish-pending':
      // Check again is the user's step, which finishes it now; on its own it waits for a restart.
      return {
        kind: 'stuck',
        text: t(
          'wslMove.orchestrator.finishPending',
          'An earlier move to the {{distro}} host is done there. Orca finishes it here when it restarts, or now with Check again.',
          { distro }
        )
      }
    // The host row already explains a pending Remove; Retry would only park again.
    case 'removal-pending':
    case 'not-now':
      return null
  }
}

/** Before "still busy", which may be long over: until the host connects, nothing checks it again. */
function waitingLine(
  record: WslMoveOrchestratorRecord,
  host: WslMoveLineHost,
  t: Translate
): WslMoveOrchestratorLine | null {
  const { state, distro } = record
  if (!record.userAsked && !(host.hasMovableProjects && isWslMoveFailingRepeatedly(record))) {
    return null
  }
  // That try did what it could: this one's projects move next, now that the earlier move is done.
  if (state.kind === 'backoff' && state.reason === 'wsl_move_finished_earlier_move') {
    return host.hasMovableProjects
      ? {
          kind: 'waiting',
          text: t(
            'wslMove.orchestrator.finishedEarlierMove',
            'Orca finished an earlier move to the {{distro}} host. Choose Check again to move the remaining projects now.',
            { distro }
          )
        }
      : null
  }
  const connected = host.connection === 'connected'
  // `waits`: an earlier move or the window held this one up, so no try of it failed.
  const heldUp = state.kind === 'backoff' && state.waits !== undefined
  if (state.kind === 'backoff' && !heldUp) {
    return failedTryLine(record, state, host, t)
  }
  if (connected && state.kind === 'backoff' && state.reason === 'wsl_move_already_in_flight') {
    return { kind: 'waiting', text: earlierMoveSettlingText(distro, t) }
  }
  if (
    connected ||
    host.connectOnLaunch ||
    (state.kind !== 'pending' && state.kind !== 'deferred' && !heldUp)
  ) {
    return null
  }
  return {
    kind: 'waiting',
    text: t(
      'wslMove.orchestrator.waitingConnectOnLaunchOff',
      'Your move to the {{distro}} host is waiting because Connect on launch is off. Choose Check again to continue.',
      { distro }
    )
  }
}

function failedTryLine(
  { distro, userAsked }: WslMoveOrchestratorRecord,
  state: WslMoveBackoff,
  host: WslMoveLineHost,
  t: Translate
): WslMoveOrchestratorLine {
  const connectFailed =
    host.connection !== 'connected' && state.reason === 'wsl_move_host_unavailable'
  const detail = failedTryDetail(state, distro, host, t)
  return {
    kind: 'waiting',
    text:
      connectFailed && userAsked
        ? t(
            'wslMove.orchestrator.waitingConnectFailed',
            "Your move to the {{distro}} host is waiting because Orca couldn't connect to it.",
            { distro }
          )
        : t(
            'wslMove.orchestrator.waitingTryFailed',
            "The last try to move to the {{distro}} host didn't work. Choose Check again to try again.",
            { distro }
          ),
    ...(detail ? { detail } : {})
  }
}

/** The host's own failure where it did not connect, else what the try itself reported. */
function failedTryDetail(
  state: WslMoveBackoff,
  distro: string,
  host: WslMoveLineHost,
  t: Translate
): string | null | undefined {
  const connected = host.connection === 'connected'
  if (!connected && state.reason === 'wsl_move_host_unavailable' && host.failure !== undefined) {
    return host.failure
  }
  if (connected || state.reason === 'wsl_move_distro_unverified') {
    return wslMoveFailureReason(state, distro, t)
  }
  return state.error && wslFailureWithoutCommand(state.error)
}

const earlierMoveSettlingText = (distro: string, t: Translate): string =>
  t(
    'wslMove.orchestrator.stuck',
    "An earlier move to the {{distro}} host hasn't finished settling.",
    { distro }
  )

/** A long path keeps its end, which names the project. */
function shortPath(path: string): string {
  const chars = Array.from(path)
  return chars.length > 120 ? `…${chars.slice(-119).join('')}` : path
}

/** The toast for a live change to parked; only the states the status line explains get one. */
export function wslMoveOrchestratorParkedToast(record: WslMoveOrchestratorRecord): string | null {
  const line = wslMoveOrchestratorLine(record)
  return line && line.kind !== 'deferred' ? line.text : null
}

/** Why the user's Move to a replaced distro's host stopped before changing anything. */
function newHostFailureText(failed: WslMoveNewHostFailure, distro: string, t: Translate): string {
  switch (failed) {
    case 'folders-unreadable':
      return t(
        'wslMove.orchestrator.distroReplacedFoldersUnreadable',
        "Couldn't check which project folders are in {{distro}}, so nothing was moved. Try Move to host again.",
        { distro }
      )
    case 'registry-unreadable':
      return t(
        'wslMove.orchestrator.distroReplacedRegistryUnreadable',
        "Couldn't read Windows' list of WSL distros, so nothing was moved. Try Move to host again.",
        { distro }
      )
    case 'window-not-saved':
      return t(
        'wslMove.orchestrator.distroReplacedWindowNotSaved',
        'Nothing was moved. Check unsaved changes in every window and keep a copy of each version before trying Move to host again.'
      )
    case 'move-running':
      return t(
        'wslMove.orchestrator.distroReplacedMoveRunning',
        'A move to the {{distro}} host is already running. Try Move to host again when it finishes.',
        { distro }
      )
  }
}
