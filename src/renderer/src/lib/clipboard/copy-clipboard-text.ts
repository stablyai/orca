import { toast } from 'sonner'
import { describeClipboardWriteFailure } from './clipboard-write-failure'
import { beginAsyncClipboardCopy, currentClipboardCopy } from './clipboard-copy-order'
import { selectedTableCells } from '#shared/markdown/table-cell-selection'

export { beginAsyncClipboardCopy }

/** Write text to the clipboard; success feedback runs only after the write resolves, failures get a vetted error toast. */
export async function copyClipboardText(args: {
  text: string
  failureMessage: string
  successMessage?: string
}): Promise<boolean> {
  let isCurrent = beginAsyncClipboardCopy()
  try {
    const write = window.api.ui.writeClipboardText(args.text)
    isCurrent = currentClipboardCopy()
    await write
  } catch (error) {
    if (isCurrent()) {
      toast.error(args.failureMessage, { description: describeClipboardWriteFailure(error) })
    }
    return false
  }
  if (!isCurrent()) {
    return false
  }
  if (args.successMessage) {
    toast.success(args.successMessage)
  }
  return true
}

/** A menu's Copy. Selected table cells go through the copy event, which adds them as a table too. */
export async function copySelectionFromMenu(args: {
  text: string
  failureMessage: string
}): Promise<void> {
  const copied =
    selectedTableCells(window.getSelection()) !== null &&
    (await window.api.ui.performNativeSelectionAction('copy'))
  if (!copied) {
    await copyClipboardText(args)
  }
}
