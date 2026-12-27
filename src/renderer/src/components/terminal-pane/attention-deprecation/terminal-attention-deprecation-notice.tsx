import { useEffect } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { TerminalAttentionDeprecatedToast } from './TerminalAttentionDeprecatedToast'

const TOAST_ID = 'terminal-attention-deprecated'

/** Whether this launch owes the one-time notice; waits for hydration so unloaded settings never count. */
export function shouldShowTerminalAttentionDeprecationNotice(input: {
  persistedUIReady: boolean
  notice: 'notice-pending' | 'done' | undefined
}): boolean {
  return input.persistedUIReady && input.notice === 'notice-pending'
}

function markNoticeSeen(): void {
  const store = useAppStore.getState()
  if (store.settings?.terminalAttentionDeprecationNotice !== 'notice-pending') {
    return
  }
  void store.updateSettings({ terminalAttentionDeprecationNotice: 'done' }).catch(console.error)
}

/** Shows the Terminal attention deprecation notice once, to profiles that had the experiment on. */
export function useTerminalAttentionDeprecationNotice(persistedUIReady: boolean): void {
  const noticePending = useAppStoreKey('settings', (settings) =>
    shouldShowTerminalAttentionDeprecationNotice({
      persistedUIReady,
      notice: settings?.terminalAttentionDeprecationNotice
    })
  )

  useEffect(() => {
    if (!noticePending) {
      return
    }
    toast.custom(
      (toastId) => <TerminalAttentionDeprecatedToast onGotIt={() => toast.dismiss(toastId)} />,
      {
        // A stable ID lets sonner dedupe StrictMode's repeat.
        id: TOAST_ID,
        duration: Infinity,
        closeButton: false,
        // Swiping would close it unread; the flag is already spent, so only Got it may close it.
        dismissible: false,
        unstyled: true
      }
    )
    // Spend it once rendered, so quitting without Got it does not bring it back next launch.
    // The toast stays open after the flag flips; only Got it closes it.
    markNoticeSeen()
  }, [noticePending])
}
