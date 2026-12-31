import { useCallback, useRef, useState } from 'react'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerError } from '../platform/haptics/haptics'
import { hostRpcErrorText } from '../transport/rpc/rpc-refusal-message'
import type { ManagedDataProvider } from './managed-data-account-section'
import type { ProviderKey } from './usage/usage-selectors'

type PickProvider = ProviderKey | ManagedDataProvider | 'antigravity'
/** The account tapped last under each agent that is still switching; null is its own login. */
export type AccountPicks = ReadonlyMap<PickProvider, string | null>
export type PickAccount = (
  provider: PickProvider,
  accountId: string | null,
  send: () => Promise<void>,
  failedTitle?: string
) => void

const NO_PICKS: AccountPicks = new Map()

/** Switches accounts one at a time for each agent. One tapped meanwhile waits, and only the last is sent. */
export function useAccountPicks(
  onSwitched: () => Promise<void>,
  onFailed: (notice: { title: string; message: string }) => void
): { picks: AccountPicks; pick: PickAccount } {
  const t = useMobileTranslation()
  const [picks, setPicks] = useState(NO_PICKS)
  // An agent is in here while it switches, with what to send next.
  const waiting = useRef(new Map<PickProvider, (() => Promise<void>) | null>())
  const pick = useCallback<PickAccount>(
    (provider, accountId, send, failedTitle) => {
      const queue = waiting.current
      const switching = queue.has(provider)
      queue.set(provider, async () => {
        try {
          await send()
          if (!queue.get(provider)) {
            await onSwitched()
          }
        } catch (error) {
          // The next one stands instead.
          if (!queue.get(provider)) {
            triggerError()
            onFailed({
              title: failedTitle ?? t('accounts.screen.switchFailed', 'Could not switch account'),
              message: hostRpcErrorText(error, t)
            })
          }
        }
      })
      setPicks((current) => new Map(current).set(provider, accountId))
      const run = async () => {
        for (let next = queue.get(provider); next; next = queue.get(provider)) {
          queue.set(provider, null)
          await next()
        }
        queue.delete(provider)
        setPicks((current) => new Map([...current].filter(([key]) => key !== provider)))
      }
      if (!switching) {
        void run()
      }
    },
    [onFailed, onSwitched, t]
  )
  return { picks, pick }
}
