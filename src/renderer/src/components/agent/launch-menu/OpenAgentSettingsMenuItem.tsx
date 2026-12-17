import { AgentSettingsMenuItem } from '@/components/agent/AgentSettingsMenuItem'
import { appStoreActions } from '@/store/actions'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Opens Settings › Agents; ends every agent list in the + menu. */
export function OpenAgentSettingsMenuItem({
  variant,
  host
}: {
  host?: RuntimeClientTarget | null
  variant?: 'launch' | 'create'
}): React.JSX.Element {
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  return (
    <AgentSettingsMenuItem
      variant={variant}
      onSelect={() => {
        openSettingsTarget({ pane: 'agents', repoId: null, ...(host ? { hostScope: host } : {}) })
        openSettingsPage()
      }}
    />
  )
}
