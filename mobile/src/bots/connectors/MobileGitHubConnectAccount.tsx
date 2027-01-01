// As the desktop's GitHubConnectAccountDialog: a code for GitHub's page, then whether the bot uses who
// signed in there.
import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import {
  BotGitHubConnectRun,
  type BotGitHubConnectCalls,
  type BotGitHubConnectView
} from '#shared/bots/connectors/bot-github-connect-run'
import { DeviceCodeSteps } from '../../accounts/sign-in/MobileHostAccountSignInSheet'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  gitHubCancelConnect,
  gitHubConnectAccount,
  gitHubConnectState,
  gitHubDisconnectAccount,
  gitHubUseAccount
} from './bot-connector-account-operations'
import { connectorLinkTarget, GITHUB_LINK_HOSTS } from './connector-link'

const NOW_OR_NEVER = { failWhenDisconnected: true }

function connectCalls(client: RpcClient, botId: string): BotGitHubConnectCalls {
  return {
    start: async () =>
      gitHubConnectAccount.interpret(
        await gitHubConnectAccount.request(client, { botId }, NOW_OR_NEVER)
      ),
    state: async (connectId) =>
      gitHubConnectState.interpret(
        await gitHubConnectState.request(client, { connectId }, NOW_OR_NEVER)
      ),
    use: async (connectId) =>
      gitHubUseAccount.interpret(
        await gitHubUseAccount.request(client, { connectId }, NOW_OR_NEVER)
      ),
    cancel: (connectId) => gitHubCancelConnect.request(client, { connectId }, NOW_OR_NEVER)
  }
}

export function MobileGitHubConnectAccount({
  client,
  bot,
  onClose,
  onConnected
}: {
  client: RpcClient
  bot: { id: string; name: string }
  onClose: () => void
  onConnected: () => void
}) {
  const t = useMobileTranslation()
  const [view, setView] = useState<BotGitHubConnectView>({ kind: 'starting' })
  const [run, setRun] = useState<BotGitHubConnectRun | null>(null)
  useEffect(() => {
    const next = new BotGitHubConnectRun(connectCalls(client, bot.id), setView)
    setRun(next)
    void next.start()
    return () => next.stop()
  }, [client, bot.id])
  const isConnected = view.kind === 'connected'
  useEffect(() => {
    if (isConnected) {
      onConnected()
    }
  }, [isConnected, onConnected])
  const again = () => void run?.start()
  // Only GitHub's own page is ever opened, whatever the host says.
  const page = view.kind === 'code' ? connectorLinkTarget(view.page, GITHUB_LINK_HOSTS) : null
  return (
    <>
      <SheetHeader
        title={
          view.kind === 'signed-in'
            ? t('bots.github.connectAccount.useTitle', 'Signed in as @{{login}}', {
                login: view.login
              })
            : t('bots.github.connectAccount.title', 'Connect a GitHub account')
        }
        leading={{ label: t('common.cancel', 'Cancel'), symbol: 'close', onPress: onClose }}
      />
      {view.kind === 'signed-in' ? (
        <>
          <SettingsNote>
            {t('bots.github.connectAccount.useNote', 'Use this account for {{bot}}?', {
              bot: bot.name
            })}
          </SettingsNote>
          <View style={{ paddingVertical: spacing.md }}>
            <SheetPrimaryButton
              label={t('bots.github.connectAccount.use', 'Use @{{login}}', { login: view.login })}
              busy={view.using}
              onPress={() => void run?.use(view.login)}
            />
          </View>
          <SettingsSection>
            <ListRow
              title={t('bots.github.connectAccount.someoneElse', 'Sign in as someone else')}
              accessibilityRole="button"
              disabled={view.using}
              onPress={again}
            />
          </SettingsSection>
        </>
      ) : view.kind === 'code' && page ? (
        <>
          <SettingsNote>
            {t(
              'bots.github.connectAccount.note',
              'Sign in on GitHub as the account {{bot}} should use, then enter this code. Any browser works.',
              { bot: bot.name }
            )}
          </SettingsNote>
          <DeviceCodeSteps key={view.userCode} url={page} userCode={view.userCode} />
        </>
      ) : view.kind === 'starting' || view.kind === 'connected' ? (
        <MobileStateView
          loading
          onRetry={null}
          title={t('bots.github.connectAccount.starting', 'Getting a code…')}
        />
      ) : (
        <MobileStateView
          icon={CircleAlert}
          title={
            view.kind === 'ended' && view.reason === 'expired'
              ? t('bots.github.connectAccount.expired', 'The code expired.')
              : view.kind === 'ended' && view.reason === 'denied'
                ? t('bots.github.connectAccount.denied', 'The sign-in was cancelled on GitHub.')
                : t('bots.github.connectAccount.failed', 'GitHub couldn’t be reached.')
          }
          action={{
            label: t('bots.github.connectAccount.newCode', 'Get a new code'),
            onPress: again
          }}
        />
      )}
    </>
  )
}

export function MobileGitHubDisconnectConfirm({
  client,
  bot,
  login,
  onClose,
  onDone
}: {
  client: RpcClient
  bot: { id: string; name: string }
  login: string
  onClose: () => void
  /** Settles either way; false when the host couldn't be reached. */
  onDone: (disconnected: boolean) => void
}) {
  const t = useMobileTranslation()
  return (
    <ConfirmContent
      title={t('bots.github.connectAccount.disconnectTitle', 'Disconnect @{{login}}?', { login })}
      message={t(
        'bots.github.connectAccount.disconnectNote',
        '{{bot}} no longer works on GitHub as @{{login}}.',
        { bot: bot.name, login }
      )}
      confirmLabel={t('bots.github.connectAccount.disconnect', 'Disconnect')}
      destructive
      onCancel={onClose}
      onConfirm={() => {
        onClose()
        void gitHubDisconnectAccount
          .request(client, { botId: bot.id }, NOW_OR_NEVER)
          .then((reply) => gitHubDisconnectAccount.interpret(reply))
          .then(
            () => onDone(true),
            () => onDone(false)
          )
      }}
    />
  )
}
