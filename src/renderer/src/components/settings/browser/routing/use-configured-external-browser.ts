import { useAppStore } from '@/store/index'
import { resolveInstalledBrowserName } from '../../../../../../shared/shell/opening/external-browser-types'

/** The installed browser external opens use; null for the OS default or while the list loads. */
export function useConfiguredExternalBrowserName(): string | null {
  const browserId = useAppStore((s) => s.settings?.externalBrowserId)
  const browsers = useAppStore((s) => s.installedBrowsers)
  return resolveInstalledBrowserName(browserId, browsers)
}
