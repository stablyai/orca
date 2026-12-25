import { RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { PaneProcessExit } from './pane-process-exit'

export function TerminalProcessExitOverlay({
  processExit,
  onRestart,
  onClose
}: {
  processExit: PaneProcessExit
  onRestart: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const capacityError = processExit.reason === 'git-bash-console-capacity'
  const inputClosed = processExit.reason === 'input-closed'
  const title = capacityError
    ? t(
        'auto.components.terminal.pane.TerminalProcessExitOverlay.capacityTitle',
        'Git Bash console limit reached'
      )
    : inputClosed
      ? t(
          'auto.components.terminal.pane.TerminalProcessExitOverlay.inputClosedTitle',
          'Terminal stopped accepting input'
        )
      : t('auto.components.terminal.pane.TerminalProcessExitOverlay.failedTitle', 'Terminal exited')
  const detail = capacityError
    ? t(
        'auto.components.terminal.pane.TerminalProcessExitOverlay.capacityDetail',
        'Git Bash reached its 128-console limit. Close unused Git Bash terminals, then restart this terminal.'
      )
    : inputClosed
      ? t(
          'auto.components.terminal.pane.TerminalProcessExitOverlay.inputClosedDetail',
          'Its program may still be running, but typing no longer reaches it. Restarting ends that program and opens a new terminal here.'
        )
      : t(
          'auto.components.terminal.pane.TerminalProcessExitOverlay.endedDetail',
          'The terminal is no longer running.'
        )

  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex items-end justify-center p-4">
      <div
        role="alert"
        className="pointer-events-auto flex w-full max-w-md flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-xs"
      >
        <div className="space-y-1">
          <div className="text-sm font-medium text-foreground">{title}</div>
          <div className="text-xs text-muted-foreground">{detail}</div>
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <X />
            {inputClosed
              ? t('auto.components.terminal.pane.TerminalProcessExitOverlay.dismiss', 'Dismiss')
              : t('auto.components.terminal.pane.TerminalProcessExitOverlay.close', 'Close')}
          </Button>
          <Button type="button" size="sm" onClick={onRestart}>
            <RotateCw />
            {t('auto.components.terminal.pane.TerminalProcessExitOverlay.restart', 'Restart')}
          </Button>
        </div>
      </div>
    </div>
  )
}
