// Adding a Composio app from Connectors, all on the phone: the desktop's Add connector Composio steps (the
// key, once for every bot on the host, then the app's sign-in at Composio in the phone's browser while the
// host waits). Composio's pages are ordinary https pages.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, ExternalLink } from 'lucide-react-native'
import { COMPOSIO_PAGES, composioLogoUrl } from '../../../../src/shared/composio/composio-apps'
import { errorMessage } from '../../../../src/shared/errors/error-message'
import { TextField } from '../../components/composer-input/TextField'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ListRow } from '../../components/list/ListGroup'
import { SheetHeader as OldSheetHeader } from '../../components/nav-bar/SheetHeader'
import { useSheetPageTop } from '../../components/nav-bar/sheet-page-scroll'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { SettingsSection } from '../../settings/settings-screen-frame'
import { useClipboardReader } from '../../platform/clipboard/clipboard'
import { openConnectorLink } from './connector-link'
import {
  composioAdd,
  composioAppRead,
  composioConnect,
  composioSetKey
} from '../../session/native-chat/transcript/bot-cards/mobile-composio-operations'
import {
  rereadMobileComposio,
  type MobileComposio
} from '../../session/native-chat/transcript/bot-cards/mobile-composio-store'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { Button } from '../../ui/components/Button'
import { Spinner } from '../../ui/components/Progress'
import { SheetHeader } from '../../ui/components/sheet-header'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { Image, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileBotTextButton } from '../MobileBotTextButton'

export type ComposioScope = {
  client: RpcClient | null
  hostKey: string
  botId: string
  composio: MobileComposio
  hostName: string
  online: boolean
  banner: ReactNode
}

const LOGO = 28

export function AppLogo({ slug, size = LOGO }: { slug: string; size?: number }) {
  return <Image source={{ uri: composioLogoUrl(slug) }} style={{ width: size, height: size }} />
}

/** Adds one Composio app to the bot: the key first if the host has none, then its sign-in. */
export function MobileBotComposioConnect(
  props: ComposioScope & {
    app: { slug: string; name: string }
    onClose: () => void
    /** Signed in (or nothing to sign in to): Connectors takes over. */
    onDone: () => void
  }
) {
  const t = useMobileTranslation()
  const { client, app, composio } = props
  // The Paper header doesn't reset the sheet's scroll, as the old one did on each new page.
  useSheetPageTop(app.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [own, setOwn] = useState(false)
  // The sign-in page opened, and the host's sign-ins as they read then.
  const [opened, setOpened] = useState<{
    url: string
    read: MobileComposio['connections']
  } | null>(null)
  // Connectors takes over once; the sign-in shows as connected on every read after.
  const done = useRef(false)
  useBackClaim(() => {
    props.onClose()
    return true
  })
  const keyReady = composio.status?.key === 'ok'
  const pending = composio.connections?.pending.find((entry) => entry.app === app.slug)
  const connected = composio.connections?.connections.some(
    (entry) => entry.app === app.slug && entry.status === 'active'
  )
  /** Asks Composio how the app signs in, then adds it, or opens its sign-in in the phone's browser. */
  const connect = async () => {
    if (!client) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      const { signIn } = composioAppRead.interpret(
        await composioAppRead.request(client, { botId: props.botId, app: app.slug })
      )
      setOwn(signIn === 'own')
      if (signIn === 'own') {
        return
      }
      if (signIn === 'none') {
        composioAdd.interpret(await composioAdd.request(client, { botId: props.botId }))
        rereadMobileComposio(props.hostKey, props.botId)
        done.current = true
        props.onDone()
        return
      }
      const { url } = composioConnect.interpret(
        await composioConnect.request(client, { botId: props.botId, app: app.slug })
      )
      setOpened({ url, read: composio.connections })
      rereadMobileComposio(props.hostKey, props.botId)
      openConnectorLink(url)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }
  // With the key in, the app's sign-in opens at once, as the desktop's dialog moves on.
  const asked = useRef(false)
  useEffect(() => {
    if (keyReady && !asked.current && !pending && !connected) {
      asked.current = true
      void connect()
    }
  })
  useEffect(() => {
    if (connected && !done.current) {
      done.current = true
      props.onDone()
    }
  })

  if (composio.status === null) {
    return (
      <View className="flex-1 items-center justify-center p-6">
        <Spinner label={t('bots.composio.reading', 'Reading Composio…')} />
      </View>
    )
  }
  if (!keyReady) {
    return <MobileBotComposioKey {...props} />
  }
  const header = (
    <SheetHeader
      kind="form"
      title={app.name}
      cancel={{ label: t('bots.apps.close', 'Close'), onPress: props.onClose }}
    />
  )
  if (own) {
    return (
      <>
        {header}
        {props.banner}
        <MobileStateView
          iconElement={<AppLogo slug={app.slug} />}
          title={t(
            'chat.botCards.composio.setUpTitle',
            '{{app}} needs a one-time setup in Composio',
            { app: app.name }
          )}
          message={t(
            'chat.botCards.composio.setUpAuthConfig',
            'In Composio, open Auth Configs, add one for {{app}}, and paste your developer app’s keys.',
            { app: app.name }
          )}
        >
          <View className="items-center gap-3">
            <Button
              label={t('chat.botCards.composio.openAuthConfigs', 'Open Auth Configs')}
              size="lg"
              icon={ExternalLink}
              onPress={() => openConnectorLink(COMPOSIO_PAGES.authConfigs)}
            />
            <Button
              label={t('chat.botCards.composio.checkAgain', 'Check again')}
              variant="secondary"
              disabled={busy}
              onPress={() => void connect()}
            />
          </View>
        </MobileStateView>
      </>
    )
  }
  const page = pending?.url ?? opened?.url
  // The host stops waiting when Composio turns it down, fails or runs out of time: a read after the
  // page opened with no wait and no sign-in.
  const ended =
    opened !== null && composio.connections !== opened.read && !pending && !connected && !busy
  const failure =
    error ??
    (ended
      ? t('bots.composio.signInEnded', 'The sign-in was turned down, failed, or took too long.')
      : null)
  const again = () => {
    setOpened(null)
    void connect()
  }
  return (
    <>
      {header}
      {props.banner}
      <MobileStateView
        iconElement={<AppLogo slug={app.slug} />}
        title={
          failure
            ? t('bots.apps.couldNotSignIn', 'Couldn’t sign in to {{app}}', { app: app.name })
            : t('bots.apps.signingIn', 'Signing in')
        }
        message={
          failure ??
          t('bots.composio.signInOnComposio', 'Sign in to {{app}} on Composio’s page.', {
            app: app.name
          })
        }
      >
        {failure ? (
          <Button
            label={t('bots.composio.tryAgain', 'Try again')}
            size="lg"
            disabled={busy || !props.online}
            onPress={again}
          />
        ) : (
          <View className="items-center gap-3">
            <View className="flex-row items-center justify-center gap-2">
              <Spinner />
              <Text variant="footnote" tone="muted" className="shrink">
                {t(
                  'chat.botCards.composio.connecting',
                  'Waiting for you to finish signing in, in your browser'
                )}
              </Text>
            </View>
            {page ? (
              <Button
                label={t('bots.apps.openPageAgain', 'Open page again')}
                variant="secondary"
                onPress={() => openConnectorLink(page)}
              />
            ) : null}
          </View>
        )}
      </MobileStateView>
      {failure ? null : (
        <Text variant="footnote" tone="muted" className="px-4 pt-2">
          {t(
            'bots.apps.closeKeepsSigningIn',
            'Sign-in continues in your browser if you close this.'
          )}
        </Text>
      )}
    </>
  )
}

/** Fix key: the key page alone, until Composio takes the new key. */
export function MobileBotComposioFixKey(props: ComposioScope & { onClose: () => void }) {
  const { onClose } = props
  useBackClaim(() => {
    onClose()
    return true
  })
  const accepted = props.composio.status?.key === 'ok'
  useEffect(() => {
    if (accepted) {
      onClose()
    }
  }, [accepted, onClose])
  return <MobileBotComposioKey {...props} />
}

/** The host's Composio key: asked before an app's sign-in, or alone (Fix key) to replace a refused one. */
export function MobileBotComposioKey(props: ComposioScope & { onClose: () => void }) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { client } = props
  const clipboard = useClipboardReader()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rejected = props.composio.status?.key === 'rejected'
  const saveKey = async (value: string) => {
    if (!client) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      composioSetKey.interpret(
        await composioSetKey.request(client, { key: value }, { failWhenDisconnected: true })
      )
      setKey('')
      rereadMobileComposio(props.hostKey, props.botId)
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setBusy(false)
    }
  }
  const trimmed = key.trim()
  const save = () => {
    if (trimmed && props.online && !busy) {
      void saveKey(trimmed)
    }
  }
  return (
    <>
      <OldSheetHeader
        title={
          rejected
            ? t('chat.botCards.composio.replaceKey', 'Replace key')
            : t('bots.apps.composio.connectTitle', 'Connect Composio')
        }
        subtitle={t('bots.apps.composio.once', 'Once, for all your bots')}
        leading={{ label: t('common.cancel', 'Cancel'), onPress: props.onClose, disabled: busy }}
        trailing={{
          label: t('common.save', 'Save'),
          onPress: save,
          disabled: !trimmed || !props.online,
          busy
        }}
      />
      {props.banner}
      {rejected ? (
        <Text variant="footnote" tone="muted" className="px-4 pt-2">
          {t(
            'chat.botCards.composio.keyRejectedNote',
            'Composio no longer accepts the saved key. Make a new one in Composio under Settings, API Keys.'
          )}
        </Text>
      ) : null}
      {/* Old row: it's a link, which the Paper row can't say. */}
      <SettingsSection first={!rejected}>
        <ListRow
          leading={<Icon icon={ArrowUpRight} size={20} color={colors.brandText} />}
          accent
          title={t('bots.composio.key.getKey', 'Get a key')}
          accessibilityRole="link"
          onPress={() => openConnectorLink(COMPOSIO_PAGES.apiKeys)}
        />
      </SettingsSection>
      <View className="pt-6">
        <TextField
          label={t('bots.composio.key.label', 'Composio API key')}
          placeholder={t('bots.composio.key.placeholder', 'Paste your key')}
          value={key}
          onChangeText={setKey}
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={save}
          trailing={
            <MobileBotTextButton
              label={t('bots.slack.token.paste', 'Paste')}
              onPress={() =>
                void clipboard
                  .readText()
                  .then((text) => setKey(text.trim()))
                  .catch(() => {})
              }
            />
          }
        />
      </View>
      {error ? (
        <Text
          variant="footnote"
          tone="danger"
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="px-4 pt-2"
        >
          {error}
        </Text>
      ) : (
        <Text variant="footnote" tone="muted" className="px-4 pt-2">
          {t('bots.apps.composio.keyOnHost', 'Stored on {{host}}; bots never see it.', {
            host: props.hostName
          })}
        </Text>
      )}
    </>
  )
}
