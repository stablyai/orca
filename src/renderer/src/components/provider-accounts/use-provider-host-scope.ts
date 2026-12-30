import { useTranslate } from '@/i18n/use-translate'
import { useLocalHostRename, useSavedHostName } from '@/runtime/hosts/display/saved-host-name'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { getProviderAccountScope, type ProviderHostScope } from './provider-account-scope'

/** The saved server's name, or null for this computer and for a server that isn't saved. */
export function useScopeServerName(target: RuntimeClientTarget): string | null {
  return useSavedHostName(target.kind === 'environment' ? target.environmentId : null) ?? null
}

export function useProviderAccountScope(target: RuntimeClientTarget): ProviderHostScope {
  const t = useTranslate()
  const serverName = useScopeServerName(target)
  const localRename = useLocalHostRename() ?? null
  return getProviderAccountScope(
    target,
    target.kind === 'environment' ? serverName : localRename,
    t
  )
}
