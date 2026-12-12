import { useCallback } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { AccountsSnapshot } from './accounts-snapshot'
import type { ProviderKey } from './usage/usage-selectors'

/** Switches the computer's Claude or Codex account; null picks the agent's own login. */
export function useSelectProviderAccount(input: {
  client: RpcClient | null
  snapshot: AccountsSnapshot | null
  refresh: () => Promise<void>
  onBusyAccountId: (id: string | null) => void
  onNotice: (notice: { title: string; message: string }) => void
}) {
  const t = useMobileTranslation()
  const { client, snapshot, refresh, onBusyAccountId, onNotice } = input
  return useCallback(
    async (provider: ProviderKey, accountId: string | null) => {
      if (!client) {
        return
      }
      const codexTarget = provider === 'codex' ? snapshot?.rateLimits.codexTarget : null
      if (provider === 'codex' && !codexTarget) {
        return
      }
      onBusyAccountId(accountId ?? `${provider}:default`)
      const method =
        provider === 'claude'
          ? 'accounts.selectClaude'
          : codexTarget?.runtime === 'wsl'
            ? 'accounts.selectCodexForTarget'
            : 'accounts.selectCodex'
      const title = t('accounts.screen.switchFailed', 'Could not switch account')
      try {
        // Use distinct WSL-targeted RPC: older hosts silently strip unknown fields, so version skew must fail before mutation.
        const params =
          codexTarget?.runtime === 'wsl' ? { accountId, target: codexTarget } : { accountId }
        const res = await client.sendRequest(method, params)
        if (!res.ok) {
          triggerError()
          onNotice({ title, message: res.error.message })
        } else {
          // Refresh optimistically so disconnected subscription cannot delay feedback.
          await refresh()
        }
      } catch (e) {
        triggerError()
        onNotice({ title, message: e instanceof Error ? e.message : String(e) })
      } finally {
        onBusyAccountId(null)
      }
    },
    [client, onBusyAccountId, onNotice, refresh, snapshot, t]
  )
}
