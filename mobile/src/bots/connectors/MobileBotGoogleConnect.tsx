// Connect Google as a page inside the bot's settings: the desktop's Add connector › Google. With the
// host signed in, Google turns on (confirmed when others can ask). With no Google app there, the
// desktop's GoogleHostChoiceDialog: Continue starts the setup in the bot's chat, where its cards carry
// on. With an app but no sign-in, Google's sign-in opens here, then Google turns on.
import { useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { FileUp } from 'lucide-react-native'
import {
  botAskerKeys,
  botOtherAskers,
  googleWhoCanAskWarning
} from '#shared/google/google-who-can-ask-warning'
import { botGoogleAccess } from '#shared/google/google-bot-accounts'
import { GOOGLE_BOT_ACCOUNTS_RUNTIME_CAPABILITY } from '#shared/google/google-connect-types'
import { googleSetupTurnOn } from '#shared/google/google-setup-card-view'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'
import { googleSetupAwaitsKey } from '#shared/google/google-setup-run'
import { googleBotConnectState } from '#shared/google/google-bot-connect-state'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMediaPicker } from '../../platform/media-picking/media-picker'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { RpcRefusedError } from '../../transport/rpc/rpc-refused-error'
import { hostCopyDataCode } from '#shared/host-copy/host-copy-error'
import { hostCopyCodeText } from '../../session/native-chat/host-copy-text'
import type { PhoneBot } from '../core/host-bots-operations'
import { BotHostConnectedContext } from '../panel/bot-host-connected'
import {
  googleBotSet,
  googleClientImport,
  googleSetupStart
} from './bot-connector-account-operations'
import { googleSetupAnswer } from '../../session/native-chat/transcript/bot-cards/mobile-bot-card-operations'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import type { GoogleSignInAsk } from './connector-pages'
import type { PhoneGoogle } from './phone-google-accounts'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { failToast } from '../../components/feedback/fail-toast'

export function MobileBotGoogleConnect(props: {
  client: RpcClient | null
  bot: PhoneBot
  google: PhoneGoogle
  /** From the chat's setup: only its account is turned on, the latest sign-in when it names none. */
  setup: { account?: string } | null
  online: boolean
  banner: ReactNode
  showToast: (message: string, durationMs?: number) => void
  onClose: () => void
  /** Google is on for the bot: its page takes over. */
  onOn: () => void
  /** The setup carries on in the bot's chat; null while no chat shows. */
  onOpenChat: (() => void) | null
  /** An app but no sign-in: Google's sign-in, then this page again to turn Google on; null once back. */
  onSignIn: ((ask: GoogleSignInAsk) => void) | null
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { bot, client } = props
  const signsIn = useRouteCapability(BOTS_GOOGLE_PHONE_SIGN_IN_RUNTIME_CAPABILITY)
  const keepsAccounts = useRouteCapability(GOOGLE_BOT_ACCOUNTS_RUNTIME_CAPABILITY)
  const [busy, setBusy] = useState(false)
  const picker = useMediaPicker()
  useBackClaim(() => {
    if (!busy) {
      props.onClose()
    }
    return true
  })
  const status = props.google.status
  const setupGrant = props.setup
    ? googleSetupTurnOn(props.setup, botGoogleAccess(bot), status?.accounts ?? [], keepsAccounts)
    : undefined
  const signedIn = status
    ? googleBotConnectState({
        allowed: bot.google === true,
        client: status.client ?? null,
        accounts: (status.accounts ?? []).map((account) => ({
          status: account.status === 'reconnect' ? 'reconnect' : 'connected'
        }))
      }).host
    : null
  // Another account signed in doesn't make the setup's ready.
  const host = signedIn === 'connected' && setupGrant === null ? 'signed-out' : signedIn
  const warning = googleWhoCanAskWarning(bot.name, botOtherAskers(bot))
  const [failed, setFailed] = useState(false)
  const fail = () => {
    setFailed(true)
    failToast(props.showToast, t('bots.errors.generic', 'Something went wrong. Try again.'))
  }

  const turnOn = () => {
    if (!client || busy) {
      return
    }
    setBusy(true)
    void googleBotSet
      .request(
        client,
        { botId: bot.id, on: true, confirmedAskers: botAskerKeys(bot), ...setupGrant },
        { failWhenDisconnected: true }
      )
      .then((reply) => googleBotSet.interpret(reply))
      .then(props.onOn, fail)
      .finally(() => setBusy(false))
  }
  const sayContinuesInChat = () =>
    props.showToast(
      t('bots.google.continuesInChat', 'Google’s setup continues in {{name}}’s chat.', {
        name: bot.name
      })
    )
  // `signIn`: an older host's app is here, so the setup starts at its own sign-in card.
  const startInChat = (signIn: boolean) => {
    if (!client) {
      return
    }
    setBusy(true)
    void (async () => {
      const { run } = googleSetupStart.interpret(
        await googleSetupStart.request(
          client,
          { botId: bot.id, from: 'add-connector' },
          { failWhenDisconnected: true }
        )
      )
      if (signIn && googleSetupAwaitsKey(run)) {
        googleSetupAnswer.interpret(
          await googleSetupAnswer.request(
            client,
            { botId: bot.id, card: 'path', values: ['import'], runId: run.id },
            { failWhenDisconnected: true }
          )
        )
      }
    })()
      .then(() => {
        if (props.onOpenChat) {
          props.onOpenChat()
        } else {
          sayContinuesInChat()
          props.onClose()
        }
      }, fail)
      .finally(() => setBusy(false))
  }
  const importFile = () => {
    if (!client) {
      return
    }
    void (async () => {
      for await (const file of picker.pickFiles()) {
        const text = new TextDecoder().decode(decodeBase64Bytes(file.base64))
        googleClientImport.interpret(
          await googleClientImport.request(client, { file: text }, { failWhenDisconnected: true })
        )
        await props.google.refresh()
        return
      }
    })().catch((error: unknown) =>
      failToast(
        props.showToast, // The host's coded refusal says what the file is instead; anything else keeps the short line.
        (error instanceof RpcRefusedError && hostCopyCodeText(hostCopyDataCode(error.data), t)) ||
          t('bots.google.file.notAFile', 'That file isn’t a Google app file. Try another.'),
        2400
      )
    )
  }

  // Signed in, nobody else asks: Google turns on with no question; with an app only, the setup's sign-in.
  // Only on a status read since this opened, not one another surface kept.
  const [openedAt] = useState(Date.now)
  const { refresh } = props.google
  useEffect(() => {
    void refresh()
  }, [refresh])
  const connected = useContext(BotHostConnectedContext)
  const started = useRef(false)
  useEffect(() => {
    if (started.current || !connected || props.google.readAt < openedAt) {
      return
    }
    if (host === 'connected' && !warning) {
      started.current = true
      turnOn()
    } else if (host === 'signed-out' || host === 'reconnect') {
      started.current = true
      // Only Google ended the sign-in: the one account signs in again.
      const accounts = status?.accounts ?? []
      const only = accounts.length === 1 ? accounts[0]?.email : undefined
      if (!signsIn) {
        startInChat(true)
      } else if (props.onSignIn) {
        props.onSignIn(only ? { account: only } : {})
      } else if (signedIn === 'connected') {
        // Signed in as another account than the setup's: its card in the chat asks which to use.
        sayContinuesInChat()
        props.onClose()
      } else {
        setFailed(true)
      }
    }
  })

  if (host === 'connected' && warning && (!props.setup || props.google.readAt >= openedAt)) {
    return (
      <ConfirmContent
        title={t('bots.google.turnOn.title', 'Turn on Google for {{name}}?', { name: bot.name })}
        message={warning}
        confirmLabel={t('bots.google.turnOn.confirm', 'Turn on')}
        destructive
        // Wait for googleBotSet in place so confirming never runs onClose (which reports google-off).
        confirmInSheet={{ ready: props.online && client !== null, busy }}
        onCancel={props.onClose}
        onConfirm={turnOn}
      />
    )
  }
  const cancelHeader = (
    <SheetHeader
      title={t('bots.google.connect', 'Connect Google')}
      leading={{
        label: t('bots.google.cancel', 'Cancel'),
        symbol: 'close',
        onPress: props.onClose
      }}
    />
  )
  if (host !== 'no-app') {
    return (
      <>
        {cancelHeader}
        {props.banner}
        {failed || (props.google.unread && (status === null || props.google.readAt < openedAt)) ? (
          <MobileStateView
            title={t('bots.errors.generic', 'Something went wrong. Try again.')}
            action={
              props.online
                ? {
                    label: t('bots.google.retry', 'Try again'),
                    onPress: () => {
                      setFailed(false)
                      started.current = false
                      void props.google.refresh()
                    }
                  }
                : null
            }
          />
        ) : (
          <MobileStateView loading title={t('bots.google.checking', 'Checking Google…')} />
        )}
      </>
    )
  }
  return (
    <>
      <SheetHeader
        title={t('bots.google.connect', 'Connect Google')}
        leading={{
          label: t('bots.google.cancel', 'Cancel'),
          symbol: 'close',
          onPress: props.onClose
        }}
        trailing={{
          label: t('bots.google.hostChoice.continue', 'Continue'),
          disabled: busy || !props.online,
          onPress: () => startInChat(false)
        }}
      />
      {props.banner}
      <SettingsNote>
        {t(
          'bots.google.hostChoice.description',
          'Choose how {{bot}} signs in to your Gmail, Calendar and Drive.',
          { bot: bot.name }
        )}
      </SettingsNote>
      <SettingsSection>
        <ListRow
          title={t('bots.google.hostChoice.self', 'Self hosted')}
          subtitle={t('bots.google.hostChoice.selfNote', 'Your own Google app.')}
          selected
          accessibilityRole="radio"
        />
        <ListRow
          title={t('bots.google.hostChoice.orca', 'Orca hosted')}
          subtitle={t('bots.google.hostChoice.orcaNote', 'Sign in with Google.')}
          value={t('bots.google.hostChoice.soon', 'Soon')}
          disabled
          accessibilityRole="radio"
        />
      </SettingsSection>
      <SettingsSection>
        <ListRow
          leading={<FileUp size={18} color={colors.textPrimary} />}
          title={t('bots.google.importFromTeam', 'Import a setup file from your team')}
          disabled={!props.online}
          onPress={importFile}
        />
      </SettingsSection>
    </>
  )
}
