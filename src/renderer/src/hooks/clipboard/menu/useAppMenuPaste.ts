import { useEffect } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { handleAppMenuPasteRequest } from '@/lib/clipboard/menu/app-menu-paste'
import type { NativePasteOptions } from '../../../../../shared/clipboard/native-paste-request'

export function useAppMenuPaste(): void {
  useEffect(() => {
    const handlePaste = (options?: NativePasteOptions): void => {
      void handleAppMenuPasteRequest({
        readClipboardText: window.api.ui.readClipboardText,
        performNativePaste: (native) =>
          window.api.ui.performNativePaste({
            ...native,
            nativePasteRequestId: options?.nativePasteRequestId
          }),
        nativePasteMode: options?.mode ?? 'paste'
      })
        .then((result) => {
          if (result.status === 'rejected' && result.reason === 'too-large') {
            toast.error(
              translate('auto.hooks.useAppMenuPaste.pasteTooLarge', 'Paste is too large.')
            )
          }
        })
        .catch(() => {
          // Only the request handler can revalidate the originally owned control after async fallback work.
          return undefined
        })
    }

    const unsubscribeAppMenuPaste = window.api.ui.onAppMenuPaste(handlePaste)
    const unsubscribeEditableContextPaste = window.api.ui.onEditableContextPaste((data) => {
      handlePaste({ mode: data.plainTextOnly ? 'paste-and-match-style' : 'paste' })
    })
    return () => {
      unsubscribeAppMenuPaste()
      unsubscribeEditableContextPaste()
    }
  }, [])
}
