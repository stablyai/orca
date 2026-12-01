import { useEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { dismissResetUndo, offerResetUndo } from './reset-undo-toast'

type ResetUndo = (() => void) | undefined

type ResetWithUndoButtonProps = Omit<
  React.ComponentProps<typeof Button>,
  'onClick' | 'onReset' | 'type' | 'hidden'
> & {
  /** Identifies the value being reset, e.g. `repo-icon:<id>`; edits of it retire the Undo. */
  resetKey: string
  /** Names what was reset in the toast, e.g. "Word separators". */
  undoLabel: string
  /** Not rendered, e.g. while the value is already the default. Stays mounted to see it come back. */
  hidden?: boolean
  /** Applies the reset; resolves to what restores the previous value, or nothing if nothing was reset. */
  onReset: (event: React.MouseEvent<HTMLButtonElement>) => ResetUndo | Promise<ResetUndo>
}

export function ResetWithUndoButton({
  resetKey,
  undoLabel,
  hidden = false,
  onReset,
  disabled,
  ...props
}: ResetWithUndoButtonProps): React.JSX.Element | null {
  // Why: Reset hides or disables at the default, so turning active again means the value was edited.
  const active = !hidden && !disabled
  const wasActive = useRef(active)
  useEffect(() => {
    if (active && !wasActive.current) {
      dismissResetUndo(resetKey)
    }
    wasActive.current = active
  }, [active, resetKey])

  if (hidden) {
    return null
  }
  return (
    <Button
      type="button"
      {...props}
      disabled={disabled}
      onClick={(event) => {
        void Promise.resolve(onReset(event)).then((undo) => {
          if (undo) {
            offerResetUndo({ resetKey, label: undoLabel, undo })
          }
        })
      }}
    />
  )
}
