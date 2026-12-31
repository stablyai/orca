// @protected-copy scope=file
// Restart ends a program that may still be running: a language pack must never misstate it.
import type { Translate } from '@/i18n/use-translate'

export function terminalInputClosedCopy(t: Translate): {
  title: string
  detail: string
  dismiss: string
  restart: string
} {
  return {
    title: t(
      'auto.components.terminal.pane.TerminalProcessExitOverlay.inputClosedTitle',
      'Terminal stopped accepting input'
    ),
    detail: t(
      'auto.components.terminal.pane.TerminalProcessExitOverlay.inputClosedDetail',
      'Its program may still be running, but typing no longer reaches it. Restarting ends that program and opens a new terminal here.'
    ),
    dismiss: t('auto.components.terminal.pane.TerminalProcessExitOverlay.dismiss', 'Dismiss'),
    restart: t(
      'auto.components.terminal.pane.TerminalProcessExitOverlay.inputClosedRestart',
      'Restart'
    )
  }
}
