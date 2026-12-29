import { useCallback } from 'react'
import type { Platform } from './MobileHero'
import { ANDROID_INSTALL_GUIDE_URL, getInstallCopy } from './mobile-platform-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function useMobileInstallActions(platform: Platform): {
  openAndroidInstallGuide: () => void
  openInstallUrl: () => void
} {
  const openInstallUrl = useCallback((): void => {
    openAppHttpLink(getInstallCopy(platform).url)
  }, [platform])

  const openAndroidInstallGuide = useCallback((): void => {
    openAppHttpLink(ANDROID_INSTALL_GUIDE_URL)
  }, [])

  return { openAndroidInstallGuide, openInstallUrl }
}
