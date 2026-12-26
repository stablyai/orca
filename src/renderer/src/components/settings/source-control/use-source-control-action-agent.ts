import { useEffect } from 'react'
import { appStoreActions } from '@/store/actions'

export function useSourceControlActionAgentInventory(enabled = true): void {
  const ensure = appStoreActions.ensureNativeDetectedAgents
  useEffect(() => {
    if (enabled) {
      void ensure()
    }
  }, [enabled, ensure])
}
