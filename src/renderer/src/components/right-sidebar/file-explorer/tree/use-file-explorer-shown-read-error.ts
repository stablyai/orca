import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useWorkspaceRuntimeEnvironmentId } from '@/lib/workspace/ownership/workspace-runtime-environment'
import { displayIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { wslBridgeOfflineRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { useOfflineRuntimeHostLabel } from '@/runtime/hosts/connections/use-offline-runtime-host'

/** An offline host's read error can be another computer's raw, untranslated words: name the host instead. */
export function useFileExplorerShownReadError(): (readError: string | null) => string | null {
  const t = useTranslate()
  const offlineHostLabel = useOfflineRuntimeHostLabel(
    useWorkspaceRuntimeEnvironmentId(useAppStoreKey('activeWorktreeId'))
  )
  return (readError) => {
    if (readError === null) {
      return null
    }
    if (offlineHostLabel !== null) {
      return t('components.native-chat.hostOutage.offline', '{{hostName}} is offline', {
        hostName: offlineHostLabel
      })
    }
    return wslBridgeOfflineRefusal(readError)
      ? (displayIpcErrorMessage(readError, t) ?? readError)
      : readError
  }
}
