import { useEffect } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { LOCAL_NATIVE_HOST_SCOPE_KEY } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useActiveAccountOwner } from '@/runtime/provider-accounts/ownership/use-active-account-owner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { useUsageMachine } from '../usage/use-usage-host-options'
import { canDetectTraeUsage } from './status-bar-agent-gating'

const LOCAL_USAGE_TARGET: RuntimeClientTarget = { kind: 'local' }

export function useTraeStatusBarAvailability() {
  const settings = useAppStoreKey('settings')
  const { shownHostId } = useUsageMachine(false)
  const accountOwner = useActiveAccountOwner(LOCAL_USAGE_TARGET, shownHostId)
  const canDetect = canDetectTraeUsage({
    settings,
    isWebClient: isWebClientLocation(),
    remoteOwned: accountOwner === null || runtimeTargetEnvironmentId(accountOwner.target) !== null,
    isWslOwner: accountOwner?.wslHostDistro != null,
    shownHostId
  })
  // Pinned local usage follows the native CLI even when the focused project runs in WSL.
  const installed = useAppStoreEntry(
    'localDetectedAgentIdsByContext',
    canDetect ? LOCAL_NATIVE_HOST_SCOPE_KEY : null,
    (ids) => ids?.includes('trae') === true
  )
  const ensure = appStoreActions.ensureNativeDetectedAgents
  useEffect(() => {
    if (canDetect) {
      void ensure()
    }
  }, [canDetect, ensure])
  return { available: canDetect && installed, canDetect }
}
