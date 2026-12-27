import { useEffect, useState } from 'react'
import type { GoogleServiceChoice } from '../../../../../../src/shared/google/google-scopes'
import { GOOGLE_GMAIL_READONLY_CAPABILITY } from '../../../../../../src/shared/google/google-connect-types'
import { googleReadyChoices } from '../../../../../../src/shared/google/google-setup-card-view'
import { googleSetupAccount } from '../../../../../../src/shared/google/google-setup-blocker'
import { BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { useBotPanelOpener } from '../../../../bots/items/bot-item-open'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { googleStatusRead } from './mobile-bot-card-operations'
import { googleServicesList } from './mobile-google-setup-copy'
import { GOOGLE_LINE_MARK, type MobileGoogleSetupScope } from './MobileGoogleSetupCardParts'

/** Opens this phone's Google sign-in for the setup, as Reconnect does in the bot's settings; null where
 *  the host signs in only on the computer. */
export function useMobileGoogleSetupSignIn({ botId, run }: MobileGoogleSetupScope): {
  signIn: (() => void) | null
  readOnlyAvailable: boolean
} {
  const opener = useBotPanelOpener(botId)
  const takesPhone = useRouteCapability(BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY)
  const readOnlyAvailable = useRouteCapability(GOOGLE_GMAIL_READONLY_CAPABILITY)
  // A legacy host can leave an empty list after dropping read-only Gmail.
  const services: GoogleServiceChoice[] = run.services ?? ['gmail']
  if (
    !opener ||
    !takesPhone ||
    !services.length ||
    (!readOnlyAvailable && services.includes('gmail-readonly'))
  ) {
    return { signIn: null, readOnlyAvailable }
  }
  const signIn = () =>
    opener.open({
      settings: {
        kind: 'google-sign-in',
        // Setup just made this computer's app, so even a saved account signs in through it.
        ask: {
          ...(run.account ? { account: run.account } : {}),
          services,
          currentApp: true
        },
        from: { kind: 'list' },
        next: 'setup',
        setupRunId: run.id,
        ...(run.kind === 'work' ? {} : { newApp: true })
      }
    })
  return { signIn, readOnlyAvailable }
}

/** What the bot can now use, by the host's reading of the account; the chosen services until it reads. */
export function MobileGoogleSetupConnected({
  scope
}: {
  scope: MobileGoogleSetupScope
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { run, client, fontScale } = scope
  const [readState, setReadState] = useState<{
    runId: string
    runAccount: string | null
    client: RpcClient
    services: GoogleServiceChoice[]
    email: string | null
    disconnected: boolean
  } | null>(null)
  const runAccount = run.account?.trim() || null
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void googleStatusRead
      .request(client, {})
      .then((response) => {
        const accounts = googleStatusRead.interpret(response).accounts
        if (!live || !accounts) {
          return
        }
        const read = googleSetupAccount({ account: runAccount ?? undefined }, accounts)
        setReadState({
          runId: run.id,
          runAccount,
          client,
          services: read ? googleReadyChoices(read) : [],
          email: read?.email?.trim() || null,
          disconnected: !read || read.status === 'reconnect'
        })
      })
      // Unread, it names what was chosen, as the computer's card does.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, runAccount, run.id])
  const current =
    readState?.runId === run.id &&
    readState.runAccount === runAccount &&
    readState.client === client
      ? readState
      : null
  const ready = current ? current.services : (run.services ?? [])
  const account = runAccount || current?.email || null
  const services = ready.length > 0 ? googleServicesList(t, locale, ready) : null
  const label = current?.disconnected
    ? t('bots.google.headline.ended', 'Google access ended.')
    : t('chat.botCards.google.connected.heading', 'Google connected')
  const detail = [account, services].filter(Boolean).join(' · ') || null
  return (
    <MobileNativeChatSettledLine
      icon={GOOGLE_LINE_MARK}
      label={label}
      detail={detail}
      wraps
      accessibilityLabel={[label, account, services].filter(Boolean).join(', ')}
      fontScale={fontScale}
    />
  )
}
