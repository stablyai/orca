import { useEffect, useRef, type RefObject } from 'react'
import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { keybindingMatchesInput } from '../../../../../../shared/keybindings/matching'
import type { DeletedIpynbCell } from './ipynb-cell-mutations'

const DELETED_CELL_UNDO_MS = 10_000

type UndoOffer = { toastId: string | number; undo: () => void }

/** Offers a deleted cell back, by toast or Ctrl/Cmd+Z, while the notebook stays open. */
export function useIpynbDeletedCellUndo(
  rootRef: RefObject<HTMLDivElement | null>,
  restoreCell: (cell: DeletedIpynbCell) => void
): (cell: DeletedIpynbCell) => void {
  const t = useTranslate()
  const offersRef = useRef<UndoOffer[]>([])

  useEffect(() => {
    const offers = offersRef.current
    const undoLatestOnShortcut = (event: KeyboardEvent): void => {
      const { target } = event
      const root = rootRef.current
      if (
        offers.length === 0 ||
        event.defaultPrevented ||
        !(target instanceof HTMLElement) ||
        !keybindingMatchesInput('Mod+Z', event, getShortcutPlatform()) ||
        // Deleting a cell takes the focused button away, which leaves the focus on the body.
        !(target === document.body || root?.contains(target)) ||
        !root?.checkVisibility() ||
        takesTyping(target)
      ) {
        return
      }
      event.preventDefault()
      offers.at(-1)?.undo()
    }
    window.addEventListener('keydown', undoLatestOnShortcut)
    return () => {
      window.removeEventListener('keydown', undoLatestOnShortcut)
      for (const { toastId } of offers.splice(0)) {
        toast.dismiss(toastId)
      }
    }
  }, [rootRef])

  return (cell) => {
    const offers = offersRef.current
    const withdraw = (): boolean => {
      const index = offers.indexOf(offer)
      if (index === -1) {
        return false
      }
      offers.splice(index, 1)
      return true
    }
    const offer: UndoOffer = {
      toastId: toast(t('auto.components.editor.IpynbViewer.cellDeleted', 'Cell deleted'), {
        duration: DELETED_CELL_UNDO_MS,
        classNames: INLINE_ACTION_CLASS_NAMES,
        onAutoClose: withdraw,
        onDismiss: withdraw,
        action: {
          label: t('auto.components.editor.ExternalFileChangeBanner.d1e830fa22', 'Undo'),
          onClick: () => offer.undo()
        }
      }),
      // A toast can still be clicked while it fades out after the notebook closed.
      undo: () => {
        if (withdraw()) {
          toast.dismiss(offer.toastId)
          restoreCell(cell)
        }
      }
    }
    offers.push(offer)
  }
}
