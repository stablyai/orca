import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'

/** Blank or out-of-range text may be half-typed, so quitting keeps the saved value instead of clearing or clamping it. */
export function useSaveNumberBeforeWindowClose(field: {
  draft: string
  value: number | undefined
  min: number
  max?: number
  commit: () => void | Promise<void>
}): void {
  const { draft, value, min, max = Infinity, commit } = field
  useSaveBeforeWindowClose(draft, async () => {
    const typed = Number(draft)
    if (draft.trim() !== '' && draft !== String(value) && typed >= min && typed <= max) {
      await commit()
    }
  })
}
