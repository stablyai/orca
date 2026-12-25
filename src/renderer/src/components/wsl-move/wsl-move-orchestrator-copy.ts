/** The words of a distro's move status line; null where the line shows nothing. */
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  WslMoveNewHostFailure,
  WslMoveOrchestratorRecord
} from '../../../../shared/wsl-move/wsl-move-orchestrator-types'
import { wslFailureWithoutCommand } from './wsl-failure-reason'

export type WslMoveOrchestratorLine =
  | { kind: 'deferred'; text: string }
  /** The user's move waits for its host or its next try; `detail`: why the last try failed. */
  | { kind: 'waiting'; text: string; detail?: string }
  | { kind: 'stuck'; text: string }
  | { kind: 'declined'; text: string }
  | { kind: 'paused'; text: string }
  /** The distro is gone (Remove), or replaced or restored (Move to its host, or Remove). */
  | { kind: 'distro-gone'; text: string }
  | { kind: 'distro-replaced'; text: string }

export type WslMoveLineHost = {
  connection: 'connected' | 'connecting' | 'off'
  connectOnLaunch: boolean
  /** Why it is not connected, in the user's language; null when the row already says it. */
  failure?: string | null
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
  if (state.kind === 'deferred') {
    return {
      kind: 'deferred',
      text: t(
        'wslMove.orchestrator.deferred',
        'Finishing your move to the {{distro}} host: some terminals or chats are still busy.',
        { distro: record.distro }
      )
    }
  }
  if (state.kind === 'distro-gone') {
    return {
      kind: 'distro-gone',
      text: t(
        'wslMove.orchestrator.distroGone',
        "{{distro}} isn't installed any more, so projects moved to its host can't open. Remove the host to remove them from Orca, or install {{distro}} again to move to its new host.",
        { distro: record.distro }
      )
    }
  }
  if (state.kind === 'distro-replaced' && state.error) {
    return {
      kind: 'distro-replaced',
      text: t(
        'wslMove.orchestrator.distroReplacedConnectFailed',
        "Couldn't connect to the {{distro}} host: {{error}}",
        { distro: record.distro, error: state.error }
      )
    }
  }
  if (state.kind === 'distro-replaced' && state.unsavedText) {
    return { kind: 'distro-replaced', text: unsavedTextStop(state.unsavedText, t) }
  }
  if (state.kind === 'distro-replaced' && state.failed) {
    return { kind: 'distro-replaced', text: newHostFailureText(state.failed, record.distro, t) }
  }
  if (state.kind === 'distro-replaced' && state.unreachable) {
    return {
      kind: 'distro-replaced',
      text: t(
        'wslMove.orchestrator.distroReplacedUnreachable',
        "Couldn't reach {{distro}}. Start it, then choose Move to host again.",
        { distro: record.distro }
      )
    }
  }
  if (state.kind === 'distro-replaced') {
    return {
      kind: 'distro-replaced',
      text: t(
        'wslMove.orchestrator.distroReplaced',
        '{{distro}} was replaced or restored since your projects moved to it. Move them to its host, or remove the host from Orca. Nothing in the distro is deleted.',
        { distro: record.distro }
      )
    }
  }
  if (state.kind !== 'parked') {
    return null
  }
  switch (state.reason) {
    case 'stuck':
      // Never "failed": the projects moved; only an earlier move's settling did not finish.
      return {
        kind: 'stuck',
        text: t(
          'wslMove.orchestrator.stuck',
          "An earlier move to the {{distro}} host hasn't finished settling.",
          { distro: record.distro }
        )
      }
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
              { distro: record.distro }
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
        text: t(
          'wslMove.orchestrator.paused',
          'Moving projects to the {{distro}} host is paused: {{reason}}.',
          { distro: record.distro, reason: pausedReason(state.reason, t) }
        )
      }
    case 'path-conflict':
      return {
        kind: 'paused',
        text: state.conflictPath
          ? t(
              'wslMove.orchestrator.pathConflict',
              'Moving projects to the {{distro}} host is paused: {{path}} is already on the host as a different project. Remove one of them, then Check again.',
              { distro: record.distro, path: shortPath(state.conflictPath) }
            )
          : t(
              'wslMove.orchestrator.pathConflictUnnamed',
              'Moving projects to the {{distro}} host is paused: a project is already on the host as a different project. Remove one of them, then Check again.',
              { distro: record.distro }
            )
      }
    case 'finish-pending':
      // Check again is the user's step, which finishes it now; on its own it waits for a restart.
      return {
        kind: 'stuck',
        text: t(
          'wslMove.orchestrator.finishPending',
          'An earlier move to the {{distro}} host is done there. Orca finishes it here when it restarts, or now with Check again.',
          { distro: record.distro }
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
  if (!record.userAsked) {
    return null
  }
  const connected = host.connection === 'connected'
  if (state.kind === 'backoff') {
    const connectFailed = !connected && state.reason === 'wsl_move_host_unavailable'
    const detail =
      connectFailed && host.failure !== undefined
        ? host.failure
        : state.error && wslFailureWithoutCommand(state.error)
    return {
      kind: 'waiting',
      text: connectFailed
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
  if (
    connected ||
    host.connectOnLaunch ||
    (state.kind !== 'pending' && state.kind !== 'deferred')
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

/** A long path keeps its end, which names the project. */
function shortPath(path: string): string {
  const chars = Array.from(path)
  return chars.length > 120 ? `…${chars.slice(-119).join('')}` : path
}

/** Short and calm: these wait for the user, and nothing was lost. */
function pausedReason(
  reason:
    | 'export-incomplete'
    | 'manifest-too-large'
    | 'host-update-required'
    | 'attempts-exhausted',
  t: Translate = translate
): string {
  switch (reason) {
    case 'export-incomplete':
      return t(
        'wslMove.orchestrator.pausedReason.exportIncomplete',
        "some saved state can't be carried over yet"
      )
    case 'manifest-too-large':
      return t(
        'wslMove.orchestrator.pausedReason.manifestTooLarge',
        'there is more saved state than one move can carry'
      )
    case 'host-update-required':
      return t('wslMove.orchestrator.pausedReason.hostUpdate', 'the host needs an update first')
    case 'attempts-exhausted':
      return t(
        'wslMove.orchestrator.pausedReason.attemptsExhausted',
        "it didn't complete after several tries"
      )
  }
}

/** The toast for a live change to parked; only the states the status line explains get one. */
export function wslMoveOrchestratorParkedToast(record: WslMoveOrchestratorRecord): string | null {
  const line = wslMoveOrchestratorLine(record)
  return line && line.kind !== 'deferred' ? line.text : null
}

/** The same words as a move that stops for unsaved text. */
function unsavedTextStop(files: readonly string[], t: Translate): string {
  return files.length === 0
    ? t(
        'wslMove.refusal.windowNotSaved',
        'Nothing was moved, because an Orca window could not save its unsaved text in time. Try again.'
      )
    : `${t(
        'wslMove.refusal.unsavedTextNotKept',
        'Nothing was moved, because the move could not keep the unsaved changes in these files. Save or close them, then try again:'
      )} ${files.join(', ')}`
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
    case 'move-running':
      return t(
        'wslMove.orchestrator.distroReplacedMoveRunning',
        'A move to the {{distro}} host is already running. Try Move to host again when it finishes.',
        { distro }
      )
  }
}
