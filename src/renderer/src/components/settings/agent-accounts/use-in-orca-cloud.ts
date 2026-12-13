// "Use in Orca Cloud" on a Claude or Codex account of this computer (Settings › Agent accounts): starts
// Orca Cloud's own sign-in for that agent and shows its progress in the page's Orca Cloud part. It is a
// separate sign-in: a token on this computer is never copied to Orca Cloud, so the browser asks the
// person to sign in (with this account, if they want it there).
import { toast } from 'sonner'
import { useOrcaCloudApiAvailable } from '@/hooks/useOrcaCloudApiAvailability'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { OrcaCloudAccountAgent } from '../../../../../shared/orca-cloud-agents/orca-cloud-agents-wire'
import { agentName } from './orca-cloud-accounts-copy'
import { AGENT_ACCOUNTS_ORCA_CLOUD_PART } from '../orca-cloud/orca-cloud-settings-anchors'

export type UseInOrcaCloudAction = { onUse: () => void }

export function startUseInOrcaCloud(agent: OrcaCloudAccountAgent): void {
  const api = window.api.orcaCloudAgents
  if (!api) {
    return
  }
  void api.start({ agent })
  toast.message(
    translate('settings.agentAccounts.useInCloud.started', 'Sign in to {{agent}} for Orca Cloud', {
      agent: agentName(agent, translate)
    }),
    {
      description: translate(
        'settings.agentAccounts.useInCloud.notCopied',
        'Your sign-in on this computer isn’t copied. Finish in your browser; progress shows under Orca Cloud below.'
      )
    }
  )
  // The part shows the browser, code and paste steps; land there so they're in view.
  useAppStore.getState().openSettingsTarget({
    pane: 'accounts',
    repoId: null,
    sectionId: AGENT_ACCOUNTS_ORCA_CLOUD_PART
  })
}

/** The row's action, only on a desktop with Orca Cloud and only for this computer's accounts. */
export function useUseInOrcaCloud(
  agent: OrcaCloudAccountAgent,
  isRemoteAccountScope: boolean
): UseInOrcaCloudAction | undefined {
  const available = useOrcaCloudApiAvailable()
  if (!available || isRemoteAccountScope || !window.api?.orcaCloudAgents) {
    return undefined
  }
  return { onUse: () => startUseInOrcaCloud(agent) }
}
