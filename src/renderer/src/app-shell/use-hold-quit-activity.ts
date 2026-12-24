import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { hasHoldQuitActiveWork } from '../../../shared/hold-quit-activity'
import { isHoldQuitEnabled } from '../../../shared/mac-hold-quit'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

export function useHoldQuitActivity(): void {
  useEffect(() => {
    if (
      getRendererAppPlatform() !== 'darwin' ||
      isWebClientLocation() ||
      !window.api.ui.setHoldQuitActivity
    ) {
      return
    }
    const publish = (): void => {
      const state = useAppStore.getState()
      window.api.ui.setHoldQuitActivity?.(
        isHoldQuitEnabled(state.settings?.holdQuitWhileAgentsWork) &&
          hasHoldQuitActiveWork(state.agentStatusByPaneKey.values())
      )
    }
    publish()
    return subscribeAppStoreKeys(['agentStatusByPaneKey', 'agentStatusEpoch', 'settings'], publish)
  }, [])
}
