import { toast } from 'sonner'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { translate } from '@/i18n/i18n'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store/index'

const AUTOMATIC_UPDATE_TOAST_ID = 'automatic-desktop-update'

function applyUpdaterStatus(status: UpdateStatus): void {
  const { updateStatus: previous, setUpdateStatus } = useAppStore.getState()
  setUpdateStatus(status)
  if (!isMainWindow()) {
    return
  }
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

export function registerUpdaterStatusIpcBridge(unsubs: (() => void)[]): void {
  // A push is newer than the snapshot asked for before it.
  let snapshotStale = false
  unsubs.push(
    window.api.updater.onStatus((status) => {
      snapshotStale = true
      applyUpdaterStatus(status)
    }),
    () => {
      snapshotStale = true
    }
  )
  void window.api.updater.getStatus().then((status) => {
    if (!snapshotStale) {
      applyUpdaterStatus(status)
    }
  })
  unsubs.push(
    window.api.updater.onClearDismissal(() => {
      useAppStore.getState().clearDismissedUpdateVersion()
    })
  )
}
