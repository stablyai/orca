import { createContext, useContext } from 'react'
import type { AutomaticAccountSwitchProvider } from '#shared/agent-accounts/automatic-switch-providers'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from '@/diagnostics/telemetry/telemetry'

type AccountPageAction = EventProps<'account_page_action'>

/** Which provider's row or accounts a control stands in; null where nothing is counted. */
export const AccountActionPlace = createContext<{
  provider: AutomaticAccountSwitchProvider
  from: Exclude<AccountPageAction['from'], 'menu'>
} | null>(null)

type Place = NonNullable<React.ContextType<typeof AccountActionPlace>>
const places = new Map<string, Place>()

/** One object per provider and place, so a new render tells no button about a change that isn't one. */
export function accountActionPlace(
  provider: Place['provider'] | undefined,
  from: Place['from']
): Place | null {
  if (!provider) {
    return null
  }
  const key = `${provider}:${from}`
  const place = places.get(key) ?? { provider, from }
  places.set(key, place)
  return place
}

/** Counts a person's own click on an account, by provider and place. Never which account. */
export function useTrackAccountAction(): (
  action: AccountPageAction['action'],
  from?: 'menu'
) => void {
  const place = useContext(AccountActionPlace)
  return (action, from) => {
    if (place) {
      track('account_page_action', { provider: place.provider, action, from: from ?? place.from })
    }
  }
}
