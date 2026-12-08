// Google's sign-in as a page inside the bot's settings, the trip Linear and GitHub use: Google's page opens
// in Orca's browser on the host, whose own loopback takes the return, and shows here in the sign-in sheet.
// Where nothing can show it there, it opens in this phone's browser and its address is pasted back, as a tool's is.
import { useEffect, useRef, type ReactNode } from 'react'
import { ArrowUpRight } from 'lucide-react-native'
import { BOT_CONNECTOR_NAMES } from '../../../../src/shared/bots/bot-templates'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Icon } from '../../ui/icon'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileGoogleMark } from '../MobileConnectorSourceIcon'
import { connectorAccountErrorMessage } from './mobile-connector-account-copy'
import { HOST_OFFLINE } from './bot-slack-operations'
import type { ConnectorPage, GoogleSignInAsk } from './connector-pages'
import { ConnectorHandoff } from './MobileConnectorAccountParts'
import type { PhoneBot } from '../host-bots-operations'
import type { PhoneGoogle } from './phone-google-accounts'
import { GOOGLE_SIGN_IN_FAILED } from './connect-host-trip'
import { CONNECT_NOT_ROUTED, usePhoneConnectTrip, useSignInOnOpen } from './use-phone-connect-trip'
import { MobileBotToolSignInPage } from '../tools/MobileBotToolSignInPage'
import { usePastedGoogleSignIn } from './connect-in-phone-browser'

function signInError(code: string, hostName: string, t: Translate): string {
  if (code === HOST_OFFLINE || code === CONNECT_NOT_ROUTED) {
    return connectorAccountErrorMessage('google', code, hostName, t)
  }
  // Otherwise the host's own sentence, as the desktop shows it.
  return code === GOOGLE_SIGN_IN_FAILED || code === 'expired'
    ? t('bots.google.signInRun.failed', 'The Google sign-in failed. Try again.')
    : code
}

export function MobileBotGoogleSignIn(props: {
  bot: PhoneBot
  google: PhoneGoogle
  ask: GoogleSignInAsk
  hostName: string
  online: boolean
  banner: ReactNode
  /** Google warns about an app that is the person's own and brand new. */
  newApp: boolean
  /** This page, reopened once the sign-in shown on the phone ends. */
  page: ConnectorPage
  onClose: () => void
  onSignedIn: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { hostName, ask } = props
  const { trip, start, cancel, showSignIn, finish } = usePhoneConnectTrip(
    'google',
    props.google.refresh
  )
  useSignInOnOpen(true, trip, () => start(ask))
  const waiting = trip.status === 'waiting'
  const close = () => {
    if (waiting) {
      cancel()
    }
    props.onClose()
  }
  useBackClaim(() => {
    close()
    return true
  })
  const linked = trip.status === 'linked'
  const done = useRef(false)
  useEffect(() => {
    if (linked && !done.current) {
      done.current = true
      props.onSignedIn()
    }
  })

  const here = trip.status === 'waiting' ? (trip.here ?? null) : null
  const pasted = usePastedGoogleSignIn(here, finish, cancel)
  if (here) {
    return (
      <MobileBotToolSignInPage
        app={BOT_CONNECTOR_NAMES.google}
        hostName={hostName}
        signIn={pasted}
        disabled={!props.online}
        banner={props.banner}
        onClose={close}
      />
    )
  }

  const error = trip.status === 'failed' ? signInError(trip.error, hostName, t) : null
  return (
    <>
      <SheetHeader
        title={t('bots.google.signIn', 'Sign in to Google')}
        subtitle={t('bots.setup.for', 'for {{name}}', { name: props.bot.name })}
        leading={
          waiting
            ? { label: t('bots.connect.cancel', 'Cancel'), onPress: close }
            : { label: t('bots.linear.setup.close', 'Close'), onPress: close }
        }
      />
      {props.banner}
      {waiting ? (
        <ConnectorHandoff
          hostName={hostName}
          message={t('bots.google.handoff', 'Pick your account and choose Allow.')}
          stuck={
            props.newApp
              ? t(
                  'bots.google.signInWarning',
                  'Google will show a warning because this app is yours and brand new. Choose Advanced, then Go to Orca, and tick every box on the next screen.'
                )
              : null
          }
          onOpenPage={showSignIn ? () => showSignIn(props.page) : null}
        />
      ) : linked ? null : (
        <>
          <ListSection
            first
            className="-mx-4"
            footer={
              error
                ? undefined
                : t('bots.connect.opensOnHost', 'Opens in Orca’s browser on {{host}}.', {
                    host: hostName
                  })
            }
          >
            <ListRow
              leading={{ kind: 'custom', node: <MobileGoogleMark size={20} />, width: 24 }}
              title={BOT_CONNECTOR_NAMES.google}
              subtitle={ask.account}
              subtitleLines={2}
            />
            <ListRow
              leading={{
                kind: 'custom',
                node: <Icon icon={ArrowUpRight} size={20} color={colors.mutedForeground} />,
                width: 24
              }}
              tone="action"
              title={
                error
                  ? t('bots.linear.setup.retry', 'Try again')
                  : t('bots.google.signIn', 'Sign in to Google')
              }
              role="link"
              disabled={!props.online}
              onPress={() => start(ask)}
            />
          </ListSection>
          {error ? <SettingsNote error>{error}</SettingsNote> : null}
        </>
      )}
    </>
  )
}
