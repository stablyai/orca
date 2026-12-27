import { ArrowUpRight, BookMarked } from 'lucide-react-native'
import type {
  ConnectorGitHubInstallation,
  gitHubLinkedAccounts
} from '../../../../src/shared/connector-bot-github-contract'
import { ListRow, LIST_LEADING_INSET } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsSection } from '../../settings/settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { PhoneBot } from '../core/host-bots-operations'

/** The linked GitHub user, and the bot that answers their requests by default. */
export function GitHubAccountSection({
  account,
  hostBots,
  online,
  onPickDefault
}: {
  account: ReturnType<typeof gitHubLinkedAccounts>[number]
  hostBots: readonly PhoneBot[]
  online: boolean
  /** None for a teammate: the default is the owner's. */
  onPickDefault: (() => void) | undefined
}) {
  const t = useMobileTranslation()
  const defaultBot = account.defaultBotId
    ? (hostBots.find((other) => other.id === account.defaultBotId)?.name ??
      t('bots.connect.otherComputer', 'A bot on another computer'))
    : t('bots.connect.askEachTime', 'Ask which bot')
  return (
    <SettingsSection title={t('bots.connect.account', 'Account')}>
      <ListRow title={t('bots.connect.linkedAs', 'Linked as')} value={`@${account.login}`} />
      {onPickDefault ? (
        <ListRow
          title={t('bots.connect.defaultBot', 'Default bot for my requests')}
          value={defaultBot}
          navigates
          disabled={!online}
          onPress={onPickDefault}
        />
      ) : null}
    </SettingsSection>
  )
}

/** The repositories one org's install covers, and the way to add more. */
export function GitHubRepositoriesSection({
  installation,
  online,
  onAdd
}: {
  installation: ConnectorGitHubInstallation
  online: boolean
  /** None for a teammate: GitHub's page is the owner's. */
  onAdd: (() => void) | undefined
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const repositories =
    installation.repositories === null
      ? [
          t('bots.github.allRepositories', 'All repositories of {{account}}', {
            account: installation.accountLogin
          })
        ]
      : installation.repositories.map((repository) => repository.fullName)
  return (
    <SettingsSection
      title={t('bots.github.setup.repositories', 'Repositories')}
      separatorInset={LIST_LEADING_INSET}
    >
      {repositories.map((name) => (
        <ListRow
          key={name}
          leading={<BookMarked size={18} color={colors.textSecondary} />}
          title={name}
        />
      ))}
      {onAdd ? (
        <ListRow
          leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
          accent
          title={t('bots.github.addMore', 'Add repositories or an organization')}
          accessibilityRole="link"
          disabled={!online}
          onPress={onAdd}
        />
      ) : null}
    </SettingsSection>
  )
}
