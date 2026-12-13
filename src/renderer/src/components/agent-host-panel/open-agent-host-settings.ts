// The panel's footer links and row actions open Settings over it; the panel closes first so focus
// lands in Settings rather than behind the sheet.
import { useAppStore } from '@/store'
import { openOrcaCloudSignInSheet } from '@/components/settings/agent-accounts/sign-in-sheet/orca-cloud-sign-in-sheet-store'
import type { AgentHostFooterLink } from './agent-host-capabilities'
import { closeAgentHostPanel } from './agent-host-panel-store'
import { AGENT_API_KEYS_ORCA_CLOUD_PART } from '@/components/settings/agent-api-keys/agent-api-keys-anchors'
import { AGENT_ACCOUNTS_ORCA_CLOUD_PART } from '@/components/settings/orca-cloud/orca-cloud-settings-anchors'

const TARGET = {
  accounts: { pane: 'accounts' },
  // Opens the sign-in sheet (below); its page is Settings › Agent accounts › Orca Cloud.
  agentAccounts: { pane: 'accounts', sectionId: AGENT_ACCOUNTS_ORCA_CLOUD_PART },
  agentApiKeys: { pane: 'agent-api-keys' },
  cloudSecrets: { pane: 'cloud-secrets' },
  customEnvironments: { pane: 'servers' },
  // Settings › Agent accounts is the overview across hosts.
  allHosts: { pane: 'accounts', sectionId: 'accounts-hosts' }
} as const satisfies Record<AgentHostFooterLink, { pane: string; sectionId?: string }>

export function openAgentHostSettings(link: AgentHostFooterLink): void {
  closeAgentHostPanel()
  if (link === 'agentAccounts') {
    openOrcaCloudSignInSheet()
    return
  }
  const target: { pane: (typeof TARGET)[AgentHostFooterLink]['pane']; sectionId?: string } =
    TARGET[link]
  const store = useAppStore.getState()
  store.openSettingsTarget({
    pane: target.pane,
    repoId: null,
    ...(target.sectionId ? { sectionId: target.sectionId } : {})
  })
  store.openSettingsPage()
}

/** The cloud panel's agent keys: Settings › Agent API keys, its Orca Cloud part (they left Cloud secrets). */
export function openAgentApiKeysOrcaCloud(): void {
  closeAgentHostPanel()
  const store = useAppStore.getState()
  store.openSettingsTarget({
    pane: 'agent-api-keys',
    repoId: null,
    sectionId: AGENT_API_KEYS_ORCA_CLOUD_PART
  })
  store.openSettingsPage()
}
