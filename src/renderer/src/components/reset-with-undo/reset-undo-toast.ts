import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'

/** Restores the value a Reset discarded; resolving to false (or rejecting) means it was not restored. */
export type UndoReset = () => void | boolean | Promise<void | boolean>

let resetUndoToastCount = 0
const retiredResetUndos = new Map<string, number>()

function resetUndoToastPrefix(resetKey: string): string {
  return `reset-undo:${resetKey}:`
}

/**
 * Reset discards a custom value in one click, so every Reset offers Undo in a toast.
 * `resetKey` names one value (e.g. one repo's icon); `label` is only the toast copy.
 */
export function offerResetUndo({
  resetKey,
  label,
  undo
}: {
  resetKey: string
  label: string
  undo: UndoReset
}): void {
  resetUndoToastCount += 1
  const failed = (): void => {
    toast.error(
      translate('resetWithUndo.undoFailed', '{{setting}} could not be restored.', {
        setting: label
      })
    )
  }
  toast(translate('resetWithUndo.message', '{{setting}} reset to default', { setting: label }), {
    // Unique per reset so a second reset of the same value cannot replace the first Undo.
    id: `${resetUndoToastPrefix(resetKey)}${resetUndoToastCount}`,
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('resetWithUndo.undo', 'Undo'),
      onClick: () => {
        void Promise.resolve(undo()).then((restored) => restored === false && failed(), failed)
      }
    }
  })
}

/** Call from every edit of the value: undoing the reset afterwards would discard that edit. */
export function dismissResetUndo(resetKey: string): void {
  retiredResetUndos.set(resetKey, resetUndoRetirements(resetKey) + 1)
  const prefix = resetUndoToastPrefix(resetKey)
  for (const active of toast.getToasts()) {
    if (String(active.id).startsWith(prefix)) {
      toast.dismiss(active.id)
    }
  }
}

/** Counts `dismissResetUndo` calls, so a reset still saving can tell an edit landed meanwhile. */
function resetUndoRetirements(resetKey: string): number {
  return retiredResetUndos.get(resetKey) ?? 0
}

/**
 * Applies a Reset; returns or resolves to what restores the previous value, or nothing if nothing
 * was reset. Only its synchronous part may call `dismissResetUndo` for its key; a later call cancels its Undo.
 */
export type ResetOutcome = void | UndoReset | Promise<UndoReset | undefined>

/** Runs a Reset from a button or menu item and offers Undo once the reset lands. */
export function runResetWithUndo({
  resetKey,
  label,
  reset
}: {
  resetKey: string
  label: string
  reset: () => ResetOutcome
}): void {
  const outcome = reset()
  // Counted after the reset's own synchronous writes, which may retire an older Undo.
  const retirements = resetUndoRetirements(resetKey)
  void Promise.resolve(outcome).then((undo) => {
    // An edit saved while this reset was saving would be discarded by its Undo.
    if (undo && resetUndoRetirements(resetKey) === retirements) {
      offerResetUndo({ resetKey, label, undo })
    }
  })
}
