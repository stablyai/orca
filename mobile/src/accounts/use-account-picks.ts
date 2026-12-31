import { useCallback, useRef, useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { hostRpcErrorText } from '../transport/rpc/rpc-refusal-message'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { ManagedDataProvider } from './managed-data-account-section'
import type { ProviderKey } from './usage/usage-selectors'

type PickProvider = ProviderKey | ManagedDataProvider | 'antigravity'
/** The account tapped last under each agent that is still switching; null is its own login. */
export type AccountPicks = ReadonlyMap<PickProvider, string | null>
export type PickAccount = (
  provider: PickProvider,
  accountId: string | null,
  send: (client: RpcClient) => Promise<void>,
  failedTitle?: string
) => void
type Pick = { send: (client: RpcClient) => Promise<void>; failedTitle: string | undefined }

const NO_PICKS: AccountPicks = new Map()
/** The last tap for each agent, kept past the screen: one still waiting as it closed must not undo a later one. */
const lastPicks = new WeakMap<RpcClient, Map<PickProvider, Pick>>()

/** Switches accounts one at a time for each agent. One tapped meanwhile waits, and only the last is sent. */
export function useAccountPicks(
  client: RpcClient | null,
  onSwitched: () => Promise<void>,
  onFailed: (notice: { title: string; message: string }) => void
): { picks: AccountPicks; pick: PickAccount } {
  const t = useMobileTranslation()
  const [picks, setPicks] = useState(NO_PICKS)
  // An agent is in here while it switches, with what to send next.
  const waiting = useRef(new Map<PickProvider, Pick | null>())
  const pick = useCallback<PickAccount>(
    (provider, accountId, send, failedTitle) => {
      if (!client) {
        return
      }
      const tapped = { send, failedTitle }
      const last = lastPicks.get(client) ?? new Map<PickProvider, Pick>()
      lastPicks.set(client, last.set(provider, tapped))
      const queue = waiting.current
      const switching = queue.has(provider)
      queue.set(provider, tapped)
      setPicks((current) => new Map(current).set(provider, accountId))
      const run = async () => {
        let unread = false
        try {
          for (let next = queue.get(provider); next || unread; next = queue.get(provider)) {
            if (!next) {
              unread = false
              await onSwitched()
              continue
            }
            queue.set(provider, null)
            if (last.get(provider) !== next) {
              continue
            }
            try {
              await next.send(client)
              unread = true
            } catch (error) {
              // One tapped since stands instead.
              if (!queue.get(provider)) {
                triggerError()
                onFailed({
                  title:
                    next.failedTitle ??
                    t('accounts.screen.switchFailed', 'Could not switch account'),
                  message: hostRpcErrorText(error, t)
                })
              }
            }
          }
        } finally {
          queue.delete(provider)
          setPicks((current) => new Map([...current].filter(([key]) => key !== provider)))
        }
      }
      if (!switching) {
        void run()
      }
    },
    [client, onFailed, onSwitched, t]
  )
  return { picks, pick }
}
