// As the desktop's GitHubConnectAccountDialog: a code for GitHub's page, then whether the bot uses who
// signed in there.
import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { View } from 'react-native'
import { CircleAlert } from 'lucide-react-native'
import { GITHUB_CODE_PAGE } from '#shared/bots/connectors/bot-github-connect'
import {
  BotGitHubConnectRun,
  BotHostOutOfReach,
  type BotGitHubConnectCalls,
  type BotGitHubConnectView
} from '#shared/bots/connectors/bot-github-connect-run'
import { DeviceCodeSteps } from '../../accounts/sign-in/MobileHostAccountSignInSheet'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { spacing } from '../../theme/mobile-theme'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import {
  gitHubCancelConnect,
  gitHubConnectAccount,
  gitHubConnectState,
  gitHubUseAccount
} from './bot-connector-account-operations'

export const NOW_OR_NEVER = { failWhenDisconnected: true }

function outOfReach(error: unknown): never {
  throw new BotHostOutOfReach(isRpcDeliveryUnknown(error))
}

function connectCalls(client: RpcClient, botId: string): BotGitHubConnectCalls {
  return {
    start: async () =>
      gitHubConnectAccount.interpret(
        await gitHubConnectAccount.request(client, { botId }, NOW_OR_NEVER).catch(outOfReach)
      ),
    state: async (connectId) =>
      gitHubConnectState.interpret(
        await gitHubConnectState.request(client, { connectId }, NOW_OR_NEVER).catch(outOfReach)
      ),
    use: async (connectId) =>
      gitHubUseAccount.interpret(
        await gitHubUseAccount.request(client, { connectId }, NOW_OR_NEVER).catch(outOfReach)
      ),
    cancel: (connectId) => gitHubCancelConnect.request(client, { connectId }, NOW_OR_NEVER)
  }
}

export function MobileGitHubConnectAccount({
  client,
  bot,
  banner,
  onClose,
  onConnected,
  refresh,
  offline,
  onUnreachable
}: {
  client: RpcClient
  bot: { id: string; name: string }
  /** Says that the computer is out of reach. */
  banner: ReactNode
  onClose: () => void
  onConnected: () => void
  /** Reads the bot's page again: the computer may have saved the account. */
  refresh: () => Promise<void>
  offline: string
  onUnreachable: () => void
}) {
  const t = useMobileTranslation()
  const [view, setView] = useState<BotGitHubConnectView>({ kind: 'starting' })
  const [run, setRun] = useState<BotGitHubConnectRun | null>(null)
  // Never a dependency: a new one must not start another code.
  const reread = useEffectEvent(() => void refresh())
  const showNext = useEffectEvent((next: BotGitHubConnectView) => {
    setView(next)
    if (next.kind === 'signed-in' && next.unsent) {
      onUnreachable()
    }
  })
  useEffect(() => {
    const calls = connectCalls(client, bot.id)
    const next = new BotGitHubConnectRun(
      calls,
      (shown) => showNext(shown),
      () => reread()
    )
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
      {banner}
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
      ) : view.kind === 'code' ? (
        <>
          <SettingsNote>
            {t(
              'bots.github.connectAccount.note',
              'Sign in on GitHub as the account {{bot}} should use, then enter this code. Any browser works.',
              { bot: bot.name }
            )}
          </SettingsNote>
          <DeviceCodeSteps key={view.userCode} url={GITHUB_CODE_PAGE} userCode={view.userCode} />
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
            view.reason === 'expired'
              ? t('bots.github.connectAccount.expired', 'The code expired.')
              : view.reason === 'denied'
                ? t('bots.github.connectAccount.denied', 'The sign-in was cancelled on GitHub.')
                : view.reason === 'notSaved'
                  ? t('bots.github.connectAccount.notSaved', 'Orca couldn’t save the account.')
                  : view.reason === 'offline'
                    ? offline
                    : view.reason === 'unclear'
                      ? t('bots.errors.generic', 'Something went wrong. Try again.')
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
