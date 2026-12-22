type SelectedTextCopyOptions = {
  text: string
  writeClipboardText: (text: string) => Promise<void>
  allowNativeCopy?: boolean
  beforeNativeCopy?: () => void
}

const NATIVE_COPY_BINDING_TIMEOUT_MS = 250
let clearPendingNativeCopyBinding: (() => void) | null = null

/** Binds the next native copy event to the captured text so a focus shift cannot copy another pane. */
function bindNextNativeCopyText(text: string): {
  clear: () => void
  armExpiry: () => void
} {
  clearPendingNativeCopyBinding?.()
  if (typeof window.addEventListener !== 'function') {
    return { clear: () => {}, armExpiry: () => {} }
  }
  let consumed = false
  let timer: number | undefined
  const clear = (): void => {
    if (timer !== undefined) {
      window.clearTimeout(timer)
      timer = undefined
    }
    window.removeEventListener('copy', onCopy, true)
    if (clearPendingNativeCopyBinding === clear) {
      clearPendingNativeCopyBinding = null
    }
  }
  const onCopy = (event: ClipboardEvent): void => {
    if (!event.clipboardData) {
      return
    }
    consumed = true
    event.clipboardData.setData('text/plain', text)
    event.preventDefault()
    event.stopImmediatePropagation()
    clear()
  }
  clearPendingNativeCopyBinding = clear
  window.addEventListener('copy', onCopy, true)
  return {
    clear,
    armExpiry: () => {
      if (consumed || clearPendingNativeCopyBinding !== clear) {
        return
      }
      timer = window.setTimeout(clear, NATIVE_COPY_BINDING_TIMEOUT_MS)
    }
  }
}

/** Copies user-selected text, falling back to its writer if native dispatch is unavailable. */
export async function copySelectedTextFromUserInput({
  text,
  writeClipboardText,
  allowNativeCopy = true,
  beforeNativeCopy
}: SelectedTextCopyOptions): Promise<void> {
  if (!text) {
    return
  }
  const platform = window.api.platform?.get?.()
  if (allowNativeCopy && platform?.platform === 'linux' && platform.displayServer === 'wayland') {
    // Keep the input serial and clipboard source on the focused Wayland connection.
    beforeNativeCopy?.()
    const binding = bindNextNativeCopyText(text)
    const dispatched = await window.api.ui.performNativeSelectionAction('copy').catch(() => false)
    if (typeof dispatched === 'number') {
      binding.clear()
      // Main reserved this position before any later window could copy.
      return window.api.ui.writeClipboardText(text, () => true, dispatched)
    }
    if (dispatched) {
      binding.armExpiry()
      return
    }
    binding.clear()
  }
  await writeClipboardText(text)
}
