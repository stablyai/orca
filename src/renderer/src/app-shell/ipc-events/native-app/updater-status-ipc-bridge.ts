import { toast } from 'sonner'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'

const AUTOMATIC_UPDATE_TOAST_ID = 'automatic-desktop-update'

function applyUpdaterStatus(status: UpdateStatus): void {
  const { updateStatus: previous, setUpdateStatus } = useAppStore.getState()
  setUpdateStatus(status)
  if (status.automaticDownload && status.state === 'downloaded' && status.installing) {
    if (!previous.automaticDownload || previous.state !== 'downloaded' || !previous.installing) {
      toast.loading(
        translate('updates.automatic.installing', 'Installing Orca {{version}}…', {
          version: status.version
        }),
        {
          id: AUTOMATIC_UPDATE_TOAST_ID,
          description: translate('updates.automatic.restarting', 'Orca will restart automatically.')
        }
      )
    }
  } else if (previous.automaticDownload && previous.state === 'downloaded' && previous.installing) {
    toast.dismiss(AUTOMATIC_UPDATE_TOAST_ID)
  }
}

/** Installs updater listeners in their historical snapshot-before-push order. */
export function registerUpdaterStatusIpcBridge(unsubs: (() => void)[]): void {
  // Current behavior intentionally permits the initial snapshot to overwrite an earlier push.
  window.api.updater.getStatus().then(applyUpdaterStatus)

  unsubs.push(window.api.updater.onStatus(applyUpdaterStatus))
  const { setKeepChangesUpdate } = useAppStore.getState()
  // This read also tells main that the window of a newly switched app opened.
  void window.api.updater.keepChanges
    .get()
    .then((snapshot) => snapshot && setKeepChangesUpdate(snapshot))
    .catch(console.error)
  unsubs.push(window.api.updater.keepChanges.onChange(setKeepChangesUpdate))
  unsubs.push(
    window.api.updater.onClearDismissal(() => {
      useAppStore.getState().clearDismissedUpdateVersion()
    })
  )
}
