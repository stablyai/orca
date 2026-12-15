import {
  catalogHost,
  catalogInvalidationKey
} from '../../../../../../../shared/settings/managed-catalog-selection'
import { useMemo } from 'react'
import { useAppStoreKey, useAppStoreKeys2 } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'

export function readCatalogHost(provider: 'claude' | 'codex') {
  const settings = useAppStore.getState().settings
  return settings ? catalogHost(settings, provider) : undefined
}

export function readCatalogRevision(provider: 'claude' | 'codex' | undefined) {
  const selection = provider && useAppStore.getState().catalogSelection?.[provider]
  return `${selection?.manual ?? 0}:${selection?.auth ?? 0}`
}

export function useManagedCatalogBinding(
  agent: string,
  local: boolean,
  waitKey: string,
  fence: number | null,
  running: boolean
) {
  const provider =
    local && (agent === 'claude' || agent === 'codex')
      ? agent === 'claude'
        ? 'claude'
        : 'codex'
      : undefined
  const manual = useAppStoreKey('catalogSelection', (s) =>
    provider ? (s?.[provider]?.manual ?? 0) : 0
  )
  const host = useAppStoreKey('settings', (s) =>
    provider && s ? catalogHost(s, provider) : undefined
  )
  const bound = !!provider && running
  const { boundId } = useMemo(
    () => ({
      waitKey,
      fence,
      manual,
      boundId: provider && bound ? readCatalogHost(provider) : undefined
    }),
    [provider, bound, waitKey, fence, manual]
  )
  const managedAccountKey = useAppStoreKeys2(
    'settings',
    'catalogSelection',
    (settings, selection) =>
      provider && settings ? catalogInvalidationKey(settings, provider, selection, boundId) : ''
  )
  return { provider, manual, host, bound, boundId, managedAccountKey } as const
}
