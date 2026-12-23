import { useEffect, useState } from 'react'
import type { GoogleServiceChoice } from '../../../../../../src/shared/google/google-scopes'
import { googleReadyChoices } from '../../../../../../src/shared/google/google-setup-card-view'
import { BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { useBotPanelOpener } from '../../../../bots/bot-item-open'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { googleStatusRead } from './mobile-bot-card-operations'
import { googleServicesList } from './mobile-google-setup-copy'
import { GOOGLE_LINE_MARK, type MobileGoogleSetupScope } from './MobileGoogleSetupCardParts'

/** Opens this phone's Google sign-in for the setup, as Reconnect does in the bot's settings; null where
 *  the host signs in only on the computer. */
export function useMobileGoogleSetupSignIn({
  botId,
  run
}: MobileGoogleSetupScope): (() => void) | null {
  const opener = useBotPanelOpener(botId)
  const takesPhone = useRouteCapability(BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY)
  if (!opener || !takesPhone) {
    return null
  }
  return () =>
    opener.open({
      settings: {
        kind: 'google-sign-in',
        // Setup just made this computer's app, so even a saved account signs in through it.
        ask: {
          ...(run.account ? { account: run.account } : {}),
          services: run.services?.length ? run.services : ['gmail'],
          currentApp: true
        },
        from: { kind: 'list' },
        next: 'setup',
        setupRunId: run.id,
        ...(run.kind === 'work' ? {} : { newApp: true })
      }
    })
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
  const [ready, setReady] = useState<GoogleServiceChoice[]>(run.services ?? [])
  const account = run.account
  useEffect(() => {
    if (!client) {
      return
    }
    let live = true
    void googleStatusRead
      .request(client, {})
      .then((response) => {
        const accounts = googleStatusRead.interpret(response).accounts ?? []
        const read = accounts.find((entry) => entry.email === account) ?? accounts[0]
        if (live && read) {
          setReady(googleReadyChoices(read))
        }
      })
      // Unread, it names what was chosen, as the computer's card does.
      .catch(() => {})
    return () => {
      live = false
    }
  }, [client, account])
  const services = ready.length > 0 ? googleServicesList(t, locale, ready) : null
  const label = t('chat.botCards.google.connected.heading', 'Google connected')
  return (
    <MobileNativeChatSettledLine
      icon={GOOGLE_LINE_MARK}
      label={label}
      detail={services}
      accessibilityLabel={[label, services, account].filter(Boolean).join(', ')}
      fontScale={fontScale}
    />
  )
}
