import type { AgentAccountsPart } from '../accounts/AgentAccountsSubsection'
import { AgentAccountsOverviewSection } from '../agent-accounts/overview/AgentAccountsOverviewSection'
import { OrcaCloudAccountsSection } from '../agent-accounts/OrcaCloudAccountsSection'
import { OrcaCloudAccountsDescription } from '../agent-accounts/OrcaCloudAccountsDescription'
import { AGENT_ACCOUNTS_ORCA_CLOUD_PART } from '../orca-cloud/orca-cloud-settings-anchors'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsRenderContext } from './settings-render-context'

/** Settings → Agent accounts, after "This computer": Hosts, then Orca Cloud's own Claude and ChatGPT
 *  sign-ins (one page per resource; they were Settings › Orca Cloud › Cloud agent sign-ins). Each
 *  Claude or Codex account on this computer also offers "Use in Orca Cloud", which starts the same
 *  separate sign-in here. Desktop only, and only in builds with an Orca Cloud control plane. */
export function orcaCloudAgentAccountsParts(
  context: SettingsRenderContext,
  t: Translate = translate
): AgentAccountsPart[] {
  const { model } = context
  if (!model.showDesktopOnlySettings || !model.orcaCloudApiAvailable) {
    return []
  }
  return [
    {
      id: 'accounts-hosts',
      title: t('settings.agentAccounts.hostsTitle', 'Hosts'),
      description: t(
        'agentAccountsOverview.description',
        'Where Claude and Codex are signed in, and which key they use. Orca never copies a sign-in between machines.'
      ),
      content: <AgentAccountsOverviewSection hideHeader />
    },
    {
      id: AGENT_ACCOUNTS_ORCA_CLOUD_PART,
      title: t('orcaCloudAccounts.title', 'Orca Cloud'),
      description: <OrcaCloudAccountsDescription />,
      content: <OrcaCloudAccountsSection hideHeader />
    }
  ]
}
