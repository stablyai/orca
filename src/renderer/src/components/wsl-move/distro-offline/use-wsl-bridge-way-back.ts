import { useTranslate } from '@/i18n/use-translate'
import { useWslHostServerFilesMissing } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'

/** How offline projects open from Windows again, and what that costs projects already on a WSL host. */
export function useWslBridgeWayBack(): string {
  const t = useTranslate()
  const hasHost = useAppStoreKey('runtimeEnvironments', (all) =>
    all.some(isWslHostRuntimeEnvironment)
  )
  // No host connects then, so there is nothing to lose.
  const isServerMissing = useWslHostServerFilesMissing()
  const wayBack = t(
    'wslMove.offline.wayBack',
    'To open WSL projects from Windows for now, turn off WSL hosts in Settings, then restart Orca.'
  )
  return hasHost && !isServerMissing
    ? `${wayBack} ${t(
        'wslMove.offline.wayBackDisconnects',
        'This also disconnects your WSL hosts and their projects. After each restart, connect a host yourself to use its projects.'
      )}`
    : wayBack
}
