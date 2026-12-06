// Signing a tool in from the phone, set up before Orca opens the browser, so the page that won't
// load at the end isn't a surprise; the address it lands on is pasted back here.
import { useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react-native'
import { ListGroup, ListRow as SettingsListRow } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Text } from '../../ui/components/Text'
import { TextField } from '../../ui/components/TextField'
import { Icon } from '../../ui/icon'
import { cn, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import type { BotToolPhoneSignIn } from './use-bot-tool-phone-sign-in'

/** A step's number, or a tick once it's done. */
export function StepNumber({ n, done = false }: { n: number; done?: boolean }) {
  const colors = useUiColors()
  return (
    <View
      className={cn(
        'size-6 items-center justify-center rounded-full',
        done ? 'bg-primary' : 'bg-fill'
      )}
    >
      {done ? (
        <Icon icon={Check} size={16} color={colors.primaryForeground} />
      ) : (
        <Text variant="footnote" weight="semibold">
          {n}
        </Text>
      )}
    </View>
  )
}

export function MobileBotToolSignInPage(props: {
  app: string
  hostName: string
  signIn: BotToolPhoneSignIn
  disabled: boolean
  banner: ReactNode
  onClose: () => void
}) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const { signIn } = props
  const [address, setAddress] = useState('')
  const attempt = signIn.attempt
  const pasted = address.trim()
  const finish = () => {
    if (pasted && attempt && !attempt.finishing) {
      signIn.finish(pasted)
    }
  }
  // This phone's shell can't open a link this long; the same attempt finishes from the browser.
  const copying = signIn.failure !== 'needs-update' && !!attempt?.url && !signIn.opensHere
  const steps = [
    {
      title: t('bots.tools.signIn.action', 'Sign in'),
      detail: copying
        ? t('bots.tools.signIn.step1Copy', 'Copy the link below and open it in your browser.')
        : t('bots.tools.signIn.step1Detail', 'Sign in to {{app}} and allow access.', {
            app: props.app
          })
    },
    {
      title: t('bots.tools.signIn.step2', 'Copy the address'),
      detail: t(
        'bots.tools.signIn.step2Detail',
        'The last page won’t load. That’s expected. Copy its address.'
      )
    },
    {
      title: t('bots.tools.signIn.step3', 'Paste it here'),
      detail: t('bots.tools.signIn.step3Detail', 'Orca finishes the sign-in on {{host}}.', {
        host: props.hostName
      })
    }
  ]
  return (
    <>
      <SheetHeader
        title={t('bots.tools.signIn.title', 'Sign in to {{app}}', { app: props.app })}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: props.onClose }}
        trailing={{
          label: t('bots.tools.signIn.finish', 'Finish'),
          onPress: finish,
          disabled: props.disabled || !attempt || !pasted,
          busy: attempt?.finishing
        }}
      />
      {props.banner}
      <SettingsSection first>
        {steps.map((step, index) => (
          <SettingsListRow
            key={step.title}
            title={step.title}
            subtitle={step.detail}
            subtitleLines={3}
            // Pasting the address shows the first two done, as the page's browser steps are.
            leading={
              <StepNumber n={index + 1} done={index < 2 && attempt !== null && pasted !== ''} />
            }
          />
        ))}
      </SettingsSection>
      {signIn.failure === 'needs-update' ? (
        <ListGroup>
          <HostUpdateNotice
            variant="row"
            hostName={props.hostName}
            feature={t(
              'bots.tools.signInNeedsNewerOrca',
              'Signing in to apps needs a newer version.'
            )}
          />
        </ListGroup>
      ) : copying ? (
        <ListSection
          className="-mx-4"
          footer={t('bots.tools.signIn.pasteInBrowser', 'Paste it into your browser to sign in.')}
        >
          <ListRow
            leading={{ kind: 'icon', icon: Copy }}
            tone="action"
            title={t('bots.tools.signIn.copyLink', 'Copy link')}
            value={signIn.copied ? t('common.copied', 'Copied') : undefined}
            onPress={() => signIn.copyLink()}
          />
        </ListSection>
      ) : attempt?.url || !attempt ? (
        <SettingsSection>
          <SettingsListRow
            leading={<Icon icon={ArrowUpRight} size={20} color={colors.brandText} />}
            accent
            title={
              attempt
                ? t('bots.tools.signIn.openAgain', 'Open page again')
                : t('bots.tools.signIn.open', 'Open sign-in page')
            }
            accessibilityRole="link"
            busy={signIn.starting}
            // Opening the page again needs only the phone's browser.
            disabled={!attempt && props.disabled}
            onPress={attempt ? signIn.openAgain : signIn.start}
          />
        </SettingsSection>
      ) : null}
      {attempt ? (
        <TextField
          className="pt-6"
          label={t('bots.tools.address', 'Address')}
          value={address}
          onChangeText={setAddress}
          placeholder={t('bots.tools.signIn.pastePlaceholder', 'Paste the address')}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          returnKeyType="done"
          disabled={attempt.finishing}
          onSubmitEditing={finish}
        />
      ) : null}
      {signIn.error ? <SettingsNote error>{signIn.error}</SettingsNote> : null}
    </>
  )
}
