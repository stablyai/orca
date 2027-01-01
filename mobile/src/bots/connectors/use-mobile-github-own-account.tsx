// The desktop's useGitHubOwnAccount: an account given to one bot, from the phone's GitHub page.
import { useCallback, useState, type ReactNode } from 'react'
import { Unplug, UserRoundPlus } from 'lucide-react-native'
import {
  gitHubWorksAsOf,
  hasConnectedGitHubAccount,
  mayConnectGitHubAccount,
  type ConnectorGitHubState
} from '#shared/connector-bot-github-contract'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { PhoneBot } from '../core/host-bots-operations'
import {
  MobileGitHubConnectAccount,
  MobileGitHubDisconnectConfirm
} from './MobileGitHubConnectAccount'

export function useMobileGitHubOwnAccount({
  client,
  bot,
  state,
  online,
  refresh,
  onUnreachable
}: {
  client: RpcClient | null
  bot: PhoneBot
  state: ConnectorGitHubState | null
  online: boolean
  refresh: () => Promise<void>
  onUnreachable: () => void
}) {
  const t = useMobileTranslation()
  const [open, setOpen] = useState<'connect' | 'disconnect' | null>(null)
  const close = () => setOpen(null)
  const connected = useCallback(() => {
    setOpen(null)
    void refresh()
  }, [refresh])
  const worksAs = gitHubWorksAsOf(state, bot.id)
  const isConnected = hasConnectedGitHubAccount(worksAs)
  const isStopped = worksAs?.kind === 'stopped'
  // Giving the bot an account is the owner's.
  const teammate = Boolean(bot.shareViewer)
  const login = isConnected && !teammate && worksAs?.kind !== 'bot' ? worksAs?.name : undefined
  const mayConnect = !teammate && mayConnectGitHubAccount(state, bot.id)
  const connectLabel = isStopped
    ? t('bots.github.connectAccount.again', 'Connect again')
    : t('bots.github.connectAccount.menu', 'Connect an account…')

  const page = (): ReactNode => {
    if (open === 'connect' && client) {
      return (
        <MobileGitHubConnectAccount
          client={client}
          bot={bot}
          onClose={close}
          onConnected={connected}
        />
      )
    }
    return open === 'disconnect' && client && login ? (
      <MobileGitHubDisconnectConfirm
        client={client}
        bot={bot}
        login={login}
        onClose={close}
        onDone={(disconnected) => (disconnected ? void refresh() : onUnreachable())}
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
