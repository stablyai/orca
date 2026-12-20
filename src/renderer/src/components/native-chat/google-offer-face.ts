// Which Google Connect card a bot's `--offer google` shows, from the host's Google and the bot's toggle.
import type {
  GoogleAccountView,
  GoogleStatusView
} from '../../../../shared/google/google-connect-types'
import { googleBotConnectState } from '../../../../shared/google/google-bot-connect-state'

export type GoogleOfferFace =
  /** No account here yet (or a host too old to keep a default): one Connect button. */
  | { kind: 'connect' }
  /** An account is here: use the default, or sign in to another; a signed-out default reconnects. */
  | { kind: 'choose'; defaultAccount: string; reconnect: boolean }
  /** On for the bot; `canAdd` once the host keeps a default. */
  | { kind: 'connected'; defaultAccount: string | null; canAdd: boolean }

export function googleOfferFace(
  google: Pick<GoogleStatusView, 'client' | 'accounts' | 'defaultAccount'>,
  allowed: boolean
): GoogleOfferFace {
  const { host } = googleBotConnectState({
    allowed,
    client: google.client,
    accounts: google.accounts
  })
  const defaultAccount = google.defaultAccount
  const fallback = google.accounts.find((account) => account.email === defaultAccount)
  // A signed-out default still takes calls without --account, so even on for the bot it reconnects.
  if (allowed && host === 'connected' && fallback?.status !== 'reconnect') {
    return {
      kind: 'connected',
      defaultAccount: defaultAccount ?? null,
      canAdd: defaultAccount !== undefined
    }
  }
  // No default to offer: an old host keeps none (a second account would break its calls), or this
  // host can't read its saved one. Connect only turns Google on; calls then ask for a default.
  if (!fallback || (host !== 'connected' && host !== 'reconnect')) {
    return { kind: 'connect' }
  }
  return {
    kind: 'choose',
    defaultAccount: fallback.email,
    reconnect: fallback.status === 'reconnect'
  }
}

export type GoogleOfferConnectAction =
  | { kind: 'setup' }
  | { kind: 'sign-in'; account?: GoogleAccountView }

/** What the offer card's Connect Google button does against a freshly read host state. */
export function googleOfferConnectAction(
  google: Pick<GoogleStatusView, 'client' | 'accounts'>,
  allowed: boolean
): GoogleOfferConnectAction {
  const { host } = googleBotConnectState({
    allowed,
    client: google.client,
    accounts: google.accounts
  })
  if (host === 'signed-out') {
    return { kind: 'sign-in' }
  }
  if (host === 'reconnect') {
    const account = google.accounts.find((entry) => entry.status === 'reconnect')
    return account ? { kind: 'sign-in', account } : { kind: 'sign-in' }
  }
  return { kind: 'setup' }
}

/**
 * How the card tells the chat about an account it just signed in: a first answer (`send`), a new
 * answer on a card that already named one (`again`; its one-time claim is spent), or nothing when the
 * account is the one the card already reads.
 */
export function googleOfferSignedInAnswer(
  email: string,
  card: { added: string | null; defaultAccount: string | null; fromConnect?: boolean }
): 'send' | 'again' | null {
  if (card.added) {
    return email === card.added ? null : 'again'
  }
  if (card.fromConnect) {
    return 'send'
  }
  return email === card.defaultAccount ? null : 'send'
}
