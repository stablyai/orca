import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { WslMoveRefusal } from '../../../../shared/wsl-move/wsl-move-driver-types'

/** Names what to close when it is known; offers a restart only where one helps. */
export function wslMovePauseFailedMessage(
  { pauseReason, terminalNames }: Pick<WslMoveRefusal, 'pauseReason' | 'terminalNames'>,
  t: Translate = translate
): string {
  const names = terminalNames?.join(', ')
  if (pauseReason === 'terminals_live' && names) {
    return t(
      'wslMove.refusal.terminalsStillOpen',
      'Nothing was moved, because these terminals are still open in the projects’ folders: {{names}}. Close them, then try again.',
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
  if (pauseReason === 'exit_daemon_silent') {
    return t(
      'wslMove.refusal.terminalServiceSilent',
      'Nothing was moved, because Orca’s terminal service did not answer. Try again in a minute. If this keeps happening, restart Orca.'
    )
  }
  return t(
    'wslMove.refusal.pauseFailed',
    'Orca could not pause the terminals in these projects, so nothing was moved. Paused terminals start again when you open them. Try again.'
  )
}
