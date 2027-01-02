// Which sign-in ties the person to their Orca account: from "Link Orca account" in Slack or Teams
// (`orca://<source>/connect?p=`), or from a bot's Slack page.
import { useEffect, useSyncExternalStore } from 'react'
import { readTeamsOffer } from '@/lib/bots/connectors/bot-teams-state'
import {
  cancelConnectorConnect,
  startConnectorConnect,
  startTeamsLinkMe
} from '@/lib/bots/connectors/connector-connect-state'
import { tripOf } from '@/lib/bots/connectors/connector-connect-store'
import { isConnectorSetupOpen } from '@/lib/connector-setup-open'
import {
  hostConnectorAccount,
  useHostConnectorAccount
} from '@/lib/bots/connectors/signed-in-orca-account'
import type { AccountLinkDeepLink } from '#shared/bot-deep-link'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

export const ACCOUNT_LINK_TRIP = 'account-link'

export type AccountLink = { hostId: ExecutionHostId; account: string | null } & (
  | (AccountLinkDeepLink & { team?: undefined })
  | { source: 'slack'; team: { id: string; name: string } }
)

let open: AccountLink | null = null
const listeners = createListenerSet()
let presses = 0
let focusBefore: Element | null = null

function publish(next: AccountLink | null): void {
  if (open) {
    cancelConnectorConnect(open.hostId, open.source, ACCOUNT_LINK_TRIP)
  } else if (next) {
    focusBefore = document.activeElement
  }
  open = next
  listeners.notify()
}

/** Slack's opens at once, over an open setup too: starting it asks the cloud, and says why it can't.
 *  Teams' only for an account that surely has it, and with no setup open, whose sign-in it would end. */
export async function openAccountLink(
  source: AccountLinkDeepLink['source'],
  pressed: string
): Promise<void> {
  const press = ++presses
  const hostId = LOCAL_EXECUTION_HOST_ID
  const account = hostConnectorAccount(hostId)
  const offered =
    source === 'slack' || (await readTeamsOffer(LOCAL_EXECUTION_HOST_ID)).status === 'on'
  // A newer link was pressed, or another account signed in, while it was asked.
  if (press !== presses || account !== hostConnectorAccount(hostId)) {
    return
  }
  // A sign-in waiting in the browser goes on: this one may be old, or nobody's.
  const busy = open
    ? tripOf(open.hostId, open.source).view.status === 'waiting'
    : source === 'teams' && isConnectorSetupOpen()
  if (offered && !busy) {
    publish({ source, pressed, hostId, account })
  }
}

/** "Sign in to Slack" on a bot's own page, as the account of the bot's computer; a paired one's is
 *  shown first. */
export function openSlackSignIn(hostId: ExecutionHostId, team: { id: string; name: string }): void {
  presses++
  const link: AccountLink = {
    source: 'slack',
    team,
    hostId,
    account: hostConnectorAccount(hostId)
  }
  publish(link)
  if (link.account !== null && hostId === LOCAL_EXECUTION_HOST_ID) {
    void startAccountLink(link, link.account)
  }
}

/** `accountId`: the Orca account the person was shown. */
export function startAccountLink(link: AccountLink, accountId: string): Promise<void> {
  if (link.source === 'teams') {
    return startTeamsLinkMe(link.pressed, ACCOUNT_LINK_TRIP)
  }
  return startConnectorConnect(link.hostId, 'slack', {
    destination: 'regular',
    owner: ACCOUNT_LINK_TRIP,
    slackLink: {
      slackPerson: link.team ? { teamId: link.team.id } : { pressed: link.pressed },
      expectedAccountId: accountId
    }
  })
}

export function closeAccountLink(): void {
  // Nor does one still being checked open it again.
  presses++
  publish(null)
}
/** Back to the setup it was opened over, which kept no trigger for it. */
export function returnAccountLinkFocus(): void {
  if (!open && focusBefore instanceof HTMLElement) {
    focusBefore.focus()
  }
}
export const isAccountLinkOpen = (): boolean => open !== null

/** Closed for good once another account signs in: it was confirmed for that one alone. One opened
 *  signed out, or before the account was read, takes the first. */
export function useAccountLink(): AccountLink | null {
  const link = useSyncExternalStore(listeners.subscribe, () => open)
  const account = useHostConnectorAccount(link?.hostId)
  const current = !link || link.account === null || link.account === account
  useEffect(() => {
    if (!current) {
      closeAccountLink()
    } else if (link?.account === null && account !== null) {
      publish({ ...link, account })
    }
  }, [current, link, account])
  return current ? link : null
}
