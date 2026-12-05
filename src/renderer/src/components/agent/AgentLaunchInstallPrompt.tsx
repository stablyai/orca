import { ExternalLink, Settings } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { openAppHttpLinkFromAnchor } from '@/lib/browser/navigation/app-http-link-open'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'

export function agentRecoveryMessage(entry: AgentPickerEntry, t: Translate): string {
  if (entry.recoveryReason === 'disabled') {
    return t(
      'components.agentSessionContinuation.agentDisabled',
      '{{agent}} is disabled in Agent settings.',
      { agent: entry.label }
    )
  }
  const local = (parseExecutionHostId(entry.rows[0]?.executionHostId)?.kind ?? 'local') === 'local'
  return local
    ? t('agentPicker.agentNotInstalled', "{{agent}} isn't installed on this machine.", {
        agent: entry.label
      })
    : t('agentPicker.agentNotInstalledOnHost', "{{agent}} isn't installed on this host.", {
        agent: entry.label
      })
}

/** An agent the host lacks or has disabled: explains why and links to install or Agent settings. */
export function AgentLaunchInstallPrompt({
  entry,
  onOpenAgentSettings
}: {
  entry: AgentPickerEntry
  onOpenAgentSettings?: () => void
}) {
  const t = useTranslate()
  const isDisabled = entry.recoveryReason === 'disabled'
  const homepageUrl = getAgentCatalog().find((agent) => agent.id === entry.agent)?.homepageUrl
  return (
    <div className="grid gap-2 px-2.5 py-3 text-xs text-muted-foreground">
      <span>{agentRecoveryMessage(entry, t)}</span>
      {(!isDisabled && homepageUrl) || onOpenAgentSettings ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {!isDisabled && homepageUrl ? (
            <Button asChild variant="outline" size="xs">
              <a
                href={homepageUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={openAppHttpLinkFromAnchor}
              >
                {t('agentPicker.installAgent', 'Install {{agent}}', { agent: entry.label })}
                <ExternalLink className="size-3" />
              </a>
            </Button>
          ) : null}
          {onOpenAgentSettings ? (
            <Button type="button" variant="outline" size="xs" onClick={onOpenAgentSettings}>
              <Settings className="size-3" />
              {t('auto.components.tab.bar.QuickLaunchButton.348a04c1ad', 'Agent settings…')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
