// Account › "Developer access": Orca API keys for the Orca CLI and MCP clients, and the apps connected to
// the account, managed in the web console. It was its own Orca Cloud page ("Orca API keys"), which read
// like a twin of Agent API keys (model keys); one row beside Team & admin says what it is.
import { KeySquare } from 'lucide-react'
import { ACCOUNT_DEVELOPER_ACCESS_ANCHOR } from '@/hooks/settings-navigation-orca-cloud-sections'
import { useTranslate } from '@/i18n/use-translate'
import { AccountConsoleRowView, useConsoleOpener } from './AccountConsoleRow'

export function AccountDeveloperAccessRowView({
  busy,
  onOpen
}: {
  busy: boolean
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <AccountConsoleRowView
      id={ACCOUNT_DEVELOPER_ACCESS_ANCHOR}
      icon={KeySquare}
      title={t('settings.cloudConsole.developerAccess.title', 'Developer access')}
      description={t(
        'settings.cloudConsole.developerAccess.description',
        'API keys for the Orca CLI and MCP clients, and apps connected to your account. Opens in your browser.'
      )}
      busy={busy}
      onOpen={onOpen}
    />
  )
}

/** Mount only while signed in to Orca Cloud. */
export function AccountDeveloperAccessRow(): React.JSX.Element {
  return <AccountDeveloperAccessRowView {...useConsoleOpener('api')} />
}
