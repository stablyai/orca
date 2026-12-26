import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { getSystemDefaultDisplayName } from '#shared/agent-accounts/managed-account-display-names'
import { useMemo, useSyncExternalStore } from 'react'
import {
  sessionAccountBinding,
  type SessionAccountSource,
  type AccountBinding
} from './ai-vault-account-binding'
import { readSessionAccount, subscribeSessionAccount } from './ai-vault-account-directory'

export function useAiVaultSessionAccount(session: SessionAccountSource): string | null {
  const systemName = useAppStoreKeyWhen(
    session.accountHome === null && !session.accountWslDistro,
    'settings',
    (settings) =>
      session.agent === 'claude' || session.agent === 'codex'
        ? getSystemDefaultDisplayName(settings?.managedAccountDisplayNames, session.agent)
        : undefined,
    undefined
  )
  const selected = sessionAccountBinding(session, systemName)
  const key = 'key' in selected ? selected.key : null
  const staticValue = 'value' in selected ? selected.value : null
  const kind = 'binding' in selected ? selected.binding.kind : null
  const profileId =
    'binding' in selected && selected.binding.kind === 'opencode' ? selected.binding.id : null
  const path =
    'binding' in selected && selected.binding.kind !== 'opencode' ? selected.binding.path : null
  const scope =
    'binding' in selected && selected.binding.kind !== 'opencode' ? selected.binding.scope : null
  const observation = useMemo(() => {
    const binding: AccountBinding | null =
      kind === 'opencode' && profileId !== null
        ? { kind, id: profileId }
        : (kind === 'claude' || kind === 'codex') && path !== null && scope !== null
          ? { kind, path, scope }
          : null
    return {
      subscribe: (listener: () => void) =>
        key !== null && binding ? subscribeSessionAccount(key, binding, listener) : () => {},
      read: () => (key === null ? staticValue : readSessionAccount(key))
    }
  }, [key, staticValue, kind, profileId, path, scope])
  return useSyncExternalStore(observation.subscribe, observation.read, observation.read)
}
