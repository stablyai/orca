import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslMoveRefusal } from '#shared/wsl-move/wsl-move-driver-types'

/** Names what to close when it is known; offers a restart only where one helps. */
export function wslMovePauseFailedMessage(
  {
    detail,
    pauseReason,
    missingWorkspaceReason,
    terminalNames,
    windowTitle,
    otherDaemon
  }: Pick<
    WslMoveRefusal,
    | 'detail'
    | 'pauseReason'
    | 'missingWorkspaceReason'
    | 'terminalNames'
    | 'windowTitle'
    | 'otherDaemon'
  >,
  t: Translate = translate
): string {
  if (detail === 'window-not-saved') {
    return t(
      'wslMove.refusal.windowNotSaved',
      'Nothing was moved, because an Orca window could not save its unsaved text in time. Try again.'
    )
  }
  if (windowTitle) {
    return t(
      'wslMove.refusal.windowNotPaused',
      'Nothing was moved, because Orca could not pause its window “{{window}}”. Try again. If this keeps happening, close that window first.',
      { window: windowTitle }
    )
  }
  const names = terminalNames?.join(', ')
  if (
    (pauseReason === 'terminals_live' || missingWorkspaceReason === 'terminal_running') &&
    names
  ) {
    return t(
      'wslMove.refusal.terminalsStillOpen',
      'Nothing was moved, because these open terminals belong to the projects or have been in their folders: {{names}}. Finish or save your work in them, close them, then try again.',
      { names }
    )
  }
  if (pauseReason === 'exit_unknown_terminal') {
    return names
      ? t(
          'wslMove.refusal.unknownTerminalsNamed',
          'Nothing was moved, because Orca can’t tell which folder these terminals are in: {{names}}. Close them, then try again.',
          { names }
        )
      : t(
          'wslMove.refusal.unknownTerminals',
          'Nothing was moved, because Orca can’t tell which folder some open terminals are in. Close any floating, setup and sign-in terminals, then try again.'
        )
  }
  if (pauseReason === 'exit_outside_daemon') {
    return names
      ? t(
          'wslMove.refusal.outsideTerminalsNamed',
          'Nothing was moved, because Orca can’t tell which folder these terminals are in: {{names}}. Close them, or restart Orca to close them, then try again.',
          { names }
        )
      : t(
          'wslMove.refusal.outsideTerminals',
          'Nothing was moved, because Orca can’t tell which folder some open terminals are in. Restart Orca to close them, then try again.'
        )
  }
  if (pauseReason === 'exit_daemon_silent' || missingWorkspaceReason === 'terminals_unlisted') {
    return t(
      'wslMove.refusal.terminalServiceSilent',
      'Nothing was moved, because Orca’s terminal service did not answer. Try again in a minute. If this keeps happening, restart Orca.'
    )
  }
  if (pauseReason === 'exit_other_daemon') {
    return otherDaemonMessage(otherDaemon, t)
  }
  return t(
    'wslMove.refusal.pauseFailed',
    'Orca could not pause the terminals in these projects, so nothing was moved. Paused terminals start again when you open them. Try again.'
  )
}

function otherDaemonMessage(otherDaemon: WslMoveRefusal['otherDaemon'], t: Translate): string {
  switch (otherDaemon) {
    case 'newer':
      return t(
        'wslMove.refusal.newerTerminalService',
        'Nothing was moved, because terminals from a newer version of Orca are still running. Reopen them from a terminal that says it was opened in a newer version, or update Orca. Then try again.'
      )
    case 'newer-with-chats':
      return t(
        'wslMove.refusal.newerTerminalServiceChats',
        'Nothing was moved, because a newer version of Orca is still running terminals and chats. Update Orca, or end those chats, then try again.'
      )
    case 'older':
      return t(
        'wslMove.refusal.olderTerminalService',
        'Nothing was moved, because terminals from an older version of Orca are still running. Restart Orca to reconnect to them, then try again.'
      )
    case 'unknown':
    case undefined:
      return t(
        'wslMove.refusal.unknownTerminalService',
        'Nothing was moved, because Orca can’t tell whether another version of its terminal service is still running. Try again in a minute. If this keeps happening, restart your computer.'
      )
  }
}
