import { useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { dismissResetUndo, offerResetUndo } from './reset-undo-toast'

type ResetWithUndoButtonProps = Omit<
  React.ComponentProps<typeof Button>,
  'onClick' | 'onReset' | 'type'
> & {
  /** Names what was reset in the toast, e.g. "Word separators". */
  undoLabel: string
  /** Applies the reset; returns what puts the previous value back, or nothing when nothing changed. */
  onReset: (event: React.MouseEvent<HTMLButtonElement>) => (() => void) | undefined
}

export function ResetWithUndoButton({
  undoLabel,
  onReset,
  disabled,
  ...props
}: ResetWithUndoButtonProps): React.JSX.Element {
  // Why: Reset hides or disables at the default, so coming back means the value was edited again.
  useEffect(() => {
    if (!disabled) {
      dismissResetUndo(undoLabel)
    }
  }, [disabled, undoLabel])

  return (
    <Button
      type="button"
      {...props}
      disabled={disabled}
      onClick={(event) => {
        const undo = onReset(event)
        if (undo) {
          offerResetUndo(undoLabel, undo)
        }
      }}
    />
  )
}
