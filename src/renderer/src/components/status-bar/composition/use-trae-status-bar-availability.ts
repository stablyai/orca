import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useActiveAccountOwner } from '@/runtime/provider-accounts/ownership/use-active-account-owner'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useUsageMachine } from '../usage/use-usage-host-options'
import { isTraeStatusBarItemAvailable } from './status-bar-agent-gating'

const LOCAL_USAGE_TARGET: RuntimeClientTarget = { kind: 'local' }

export function useTraeStatusBarItemAvailable(): boolean {
  const settings = useAppStoreKey('settings')
  const localDetectedAgentIds = useAppStoreKey('detectedAgentIds')
  const { shownHostId } = useUsageMachine(false)
  const isWebClient = isWebClientLocation()
  const accountOwner = useActiveAccountOwner(LOCAL_USAGE_TARGET, shownHostId)
  const isWslOwner = accountOwner?.wslHostDistro != null
  return isTraeStatusBarItemAvailable({
    detectedAgentIds: localDetectedAgentIds,
    settings,
    isWebClient,
    remoteOwned:
      accountOwner === null ||
      runtimeTargetEnvironmentId(accountOwner.target) !== null ||
      isWslOwner,
    isWslOwner,
    shownHostId
  })
}
