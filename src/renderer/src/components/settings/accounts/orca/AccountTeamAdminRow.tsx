// Account › "Team & admin": the one desktop entry to team, billing and admin settings, which live
// in the Orca Cloud web console. It opens the console home signed in with a single-use ticket.
import { Users } from 'lucide-react'
import { ACCOUNT_TEAM_ADMIN_ANCHOR } from '@/hooks/settings-navigation-orca-cloud-sections'
import { useTranslate } from '@/i18n/use-translate'
import { AccountConsoleRowView, useConsoleOpener } from './AccountConsoleRow'

export function AccountTeamAdminRowView({
  busy,
  onOpen
}: {
  busy: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <AccountConsoleRowView
      id={ACCOUNT_TEAM_ADMIN_ANCHOR}
      icon={Users}
      title={t('settings.cloudConsole.teamAdmin.title', 'Team & admin')}
      description={t(
        'settings.cloudConsole.teamAdmin.description',
        'Manage members, billing, single sign-on and the audit log in your browser.'
      )}
      busy={busy}
      onOpen={onOpen}
    />
  )
}

/** Mount only while signed in to Orca Cloud. */
export function AccountTeamAdminRow(): React.JSX.Element {
  return <AccountTeamAdminRowView {...useConsoleOpener('home')} />
}
