import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'

export type TerminalDropWriteFailureReason =
  | 'operation-timeout'
  | 'target-stale'
  | 'write-rejected'
  | 'draft-typed'

export function showTerminalDropWriteFailure({
  skippedControlPaths,
  failureReason: reason
}: {
  skippedControlPaths: boolean
  failureReason?: TerminalDropWriteFailureReason
}): void {
  if (skippedControlPaths) {
    toast.message(
      translate(
        'terminal.fileDrop.skippedControlPaths',
        'This Windows terminal skipped paths containing control characters.'
      )
    )
  }
  if (!reason || reason === 'target-stale' || reason === 'draft-typed') {
    return
  }
  toast.error(
    reason === 'operation-timeout'
      ? translate(
          'auto.components.terminal.pane.terminal.drop.handler.writeTimeout',
          'File drop cancelled: terminal did not accept the path before the safety timeout.'
        )
      : translate(
          'auto.components.terminal.pane.terminal.drop.handler.writeRejected',
          'File drop cancelled: terminal could not accept the path.'
        )
  )
}
