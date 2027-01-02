import { AgentSettingsMenuItem } from '@/components/agent/settings-dialog/AgentSettingsMenuItem'
import { appStoreActions } from '@/store/actions'

/** Opens Settings › Agents; ends every agent list in the + menu. */
export function OpenAgentSettingsMenuItem({
  variant
}: {
  variant?: 'launch' | 'create'
}): React.JSX.Element {
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  return (
    <AgentSettingsMenuItem
      variant={variant}
      onSelect={() => {
        openSettingsTarget({ pane: 'agents', repoId: null })
        openSettingsPage()
      }}
    />
  )
}
