import { useAppStoreFields } from '@/store/use-app-store-keys'

/** Whether that update speaks for itself, so the popup for a new version stays away. */
export function useKeepChangesCardActive(): boolean {
  return useAppStoreFields(
    ['keepChangesUpdate', 'keepChangesCardHidden', 'updateStatus'],
    ({ keepChangesUpdate, keepChangesCardHidden, updateStatus }) => {
      const status = keepChangesUpdate?.status
      if (!status || status.phase === 'idle') {
        return false
      }
      // One that was put off must not hide a later release.
      const waits = status.phase === 'ready' || status.phase === 'stopped'
      const newer = updateStatus.state === 'available' && updateStatus.version !== status.version
      return !(waits && newer && keepChangesCardHidden)
    }
  )
}
