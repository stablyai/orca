// The desktop's useGitHubOwnAccount: an account given to one bot, from the phone's GitHub page.
import { useCallback, useState, type ReactNode } from 'react'
import { Unplug, UserRoundPlus } from 'lucide-react-native'
import { gitHubOwnAccount, type ConnectorGitHubState } from '#shared/connector-bot-github-contract'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import { ConfirmContent } from '../../components/sheets/ConfirmModal'
import { gitHubDisconnectAccount } from './bot-connector-account-operations'
import { MobileGitHubConnectAccount, NOW_OR_NEVER } from './MobileGitHubConnectAccount'

export function useMobileGitHubOwnAccount({
  client,
  bot,
  state,
  online,
  banner,
  refresh,
  offline,
  onUnreachable
}: {
  client: RpcClient | null
  bot: PhoneBot
  state: ConnectorGitHubState | null
  online: boolean
  banner: ReactNode
  refresh: () => Promise<void>
  offline: string
  onUnreachable: () => void
}) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState<'connect' | 'disconnect' | null>(null)
  const close = () => setOpen(null)
  const connected = useCallback(() => setOpen(null), [])
  const { isConnected, isStopped, login, mayConnect } = gitHubOwnAccount(
    state,
    bot.id,
    Boolean(bot.shareViewer)
  )
  const connectLabel = isStopped
    ? t('bots.github.connectAccount.again', 'Connect again')
    : t('bots.github.connectAccount.menu', 'Work as another account…')

  const page = (): ReactNode => {
    if (open === 'connect' && client) {
      return (
        <MobileGitHubConnectAccount
          client={client}
          bot={bot}
          banner={banner}
          onClose={close}
          onConnected={connected}
          refresh={refresh}
          offline={offline}
          onUnreachable={onUnreachable}
        />
      )
    }
    return open === 'disconnect' && client && login ? (
      <ConfirmContent
        title={t('bots.github.connectAccount.disconnectTitle', 'Disconnect @{{login}}?', { login })}
        message={t(
          'bots.github.connectAccount.disconnectNote',
          '{{bot}} no longer works on GitHub as @{{login}}.',
          { bot: bot.name, login }
        )}
        confirmLabel={t('bots.github.connectAccount.disconnect', 'Disconnect')}
        destructive
        onCancel={close}
        onConfirm={() => {
          close()
          void gitHubDisconnectAccount
            .request(client, { botId: bot.id, login }, NOW_OR_NEVER)
            .then(gitHubDisconnectAccount.interpret)
            .then(refresh, onUnreachable)
        }}
      />
    ) : null
  }

  return {
    isConnected,
    /** In place of the GitHub page while it is open. */
    page: page(),
    /** Closes that page; false when there was none. */
    dismiss: () => {
      close()
      return open !== null
    },
    connectAgain:
      isStopped && mayConnect ? (
        <SettingsSection>
          <ListRow
            title={connectLabel}
            accent
            accessibilityRole="button"
            disabled={!online}
            onPress={() => setOpen('connect')}
          />
        </SettingsSection>
      ) : null,
    menu: [
      ...(mayConnect && (!isConnected || isStopped)
        ? [
            {
              label: connectLabel,
              icon: UserRoundPlus,
              disabled: !online,
              onPress: () => setOpen('connect')
            }
          ]
        : []),
      ...(login
        ? [
            {
              label: t('bots.github.connectAccount.disconnectMenu', 'Disconnect @{{login}}…', {
                login
              }),
              icon: Unplug,
              disabled: !online,
              onPress: () => setOpen('disconnect')
            }
          ]
        : [])
    ]
  }
}
