import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import { googleReadyChoices, googleSetupUsableAccount } from '#shared/google/google-setup-card-view'
import { BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY } from '../../../../../../src/shared/bot-runtime-capabilities'
import { useBotPanelOpener } from '../../../../bots/items/bot-item-open'
import { useRouteCapability } from '../../../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../../../i18n/use-mobile-translation'
import type { PhoneGoogleStatus } from '../../../../bots/connectors/phone-google-accounts'
import { MobileNativeChatSettledLine } from '../kit/MobileNativeChatSettledLine'
import { googleServicesList } from './mobile-google-setup-copy'
import { GOOGLE_LINE_MARK, type MobileGoogleSetupScope } from './MobileGoogleSetupCardParts'

export const setupSignInPage = (run: GoogleSetupRun, account = run.account) => ({
  kind: 'google-sign-in' as const,
  // Setup just made this computer's app, so even a saved account signs in through it.
  ask: {
    ...(account ? { account } : {}),
    services: run.services?.length ? run.services : ['gmail' as const],
    currentApp: true
  },
  from: { kind: 'list' as const },
  next: 'setup' as const,
  setupRunId: run.id,
  ...(run.kind === 'work' ? {} : { newApp: true as const })
})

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
  return () => opener.open({ settings: setupSignInPage(run) })
}

/** What the bot can now use, by the host's reading of the account; the chosen services until it reads. */
export function MobileGoogleSetupConnected({
  scope,
  status
}: {
  scope: MobileGoogleSetupScope
  status: PhoneGoogleStatus | null
}): React.JSX.Element {
  const t = useMobileTranslation()
  const locale = intlLocaleFor(useMobileUiLocale())
  const { run, access, fontScale } = scope
  const read = googleSetupUsableAccount(run, access, status?.accounts ?? [])
  const ready = read ? googleReadyChoices(read) : (run.services ?? [])
  const account = read?.email.trim() || run.account?.trim() || null
  const services = ready.length > 0 ? googleServicesList(t, locale, ready) : null
  const label = t('chat.botCards.google.connected.heading', 'Google connected')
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
