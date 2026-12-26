import { createContext, useContext, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'

export type ResetUndoSession = ReturnType<typeof createResetUndoSession>

function createResetUndoSession() {
  const toastIds = new Map<string, string | number>()
  let attached = false
  const withdraw = (field: string): void => {
    const id = toastIds.get(field)
    if (id !== undefined) {
      toastIds.delete(field)
      toast.dismiss(id)
    }
  }
  return {
    withdraw,
    offer(field: string, label: string, undo: () => void): void {
      withdraw(field)
      // A reset can finish saving after its editor closed.
      if (!attached) {
        return
      }
      toastIds.set(
        field,
        toast(translate('resetUndo.message', '{{setting}} reset to default', { setting: label }), {
          classNames: INLINE_ACTION_CLASS_NAMES,
          action: { label: translate('resetUndo.undo', 'Undo'), onClick: undo }
        })
      )
    },
    attach(): () => void {
      attached = true
      return () => {
        attached = false
        for (const field of toastIds.keys()) {
          withdraw(field)
        }
      }
    }
  }
}

/** One editor's open Undos; closing the editor withdraws them. */
export function useResetUndoSession(): ResetUndoSession {
  const [session] = useState(createResetUndoSession)
  useEffect(() => session.attach(), [session])
  return session
}

/** Provided by an editor whose fields can remount while a reset saves. */
export const ResetUndoSessionContext = createContext<ResetUndoSession | null>(null)

/** Returns a function that offers Undo for a reset of hand-typed text, until that text is edited again. */
export function useResetUndo({
  field = 'field',
  label,
  atDefault
}: {
  /** Names the field within a shared `ResetUndoSessionContext`. */
  field?: string
  label: string
  /** Whether the text shown now is what Reset left. */
  atDefault: boolean
}): (undo: () => void) => void {
  const ownSession = useResetUndoSession()
  const session = useContext(ResetUndoSessionContext) ?? ownSession
  useEffect(() => {
    if (!atDefault) {
      session.withdraw(field)
    }
  }, [atDefault, field, session])
  return (undo) => session.offer(field, label, undo)
}
