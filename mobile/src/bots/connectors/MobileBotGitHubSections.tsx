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
  teammate,
  notInstalled,
  onPickDefault,
  onUnlink
}: {
  account: ReturnType<typeof gitHubLinkedAccounts>[number]
  hostBots: readonly PhoneBot[]
  online: boolean
  /** The default is the owner's. */
  teammate: boolean
  /** Other users reach an installation, this one none; the page says so when nobody does. */
  notInstalled: boolean
  onPickDefault: () => void
  onUnlink: (() => void) | null
}) {
  const t = useMobileTranslation()
  const defaultBot = account.defaultBotId
    ? (hostBots.find((other) => other.id === account.defaultBotId)?.name ??
      t('bots.connect.otherComputer', 'A bot on another computer'))
    : t('bots.connect.askEachTime', 'Ask which bot')
  return (
    <SettingsSection title={t('bots.connect.account', 'Account')}>
      <ListRow
        title={t('bots.connect.linkedAs', 'Linked as')}
        subtitle={
          notInstalled
            ? t('settings.bots.githubStatus.notInstalled', 'Orca not installed')
            : undefined
        }
        value={`@${account.login}`}
      />
      {teammate ? null : (
        <ListRow
          title={t('bots.connect.defaultBot', 'Default bot for my requests')}
          value={defaultBot}
          navigates
          disabled={!online}
          onPress={onPickDefault}
        />
      )}
      {onUnlink ? (
        <ListRow
          title={t('bots.github.account.unlink', 'Unlink GitHub account')}
          destructive
          disabled={!online}
          accessibilityRole="button"
          onPress={onUnlink}
        />
      ) : null}
    </SettingsSection>
  )
}

/** The repositories one org's install covers, and the way to add more. */
export function GitHubRepositoriesSection({
  installation,
  online,
  teammate,
  onAdd
}: {
  installation: ConnectorGitHubInstallation
  online: boolean
  /** GitHub's page is the owner's. */
  teammate: boolean
  onAdd: () => void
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
      {teammate ? null : (
        <ListRow
          leading={<ArrowUpRight size={18} color={colors.accentBlue} />}
          accent
          title={t('bots.github.addMore', 'Add repositories or an organization')}
          accessibilityRole="link"
          disabled={!online}
          onPress={onAdd}
        />
      )}
    </SettingsSection>
  )
}
