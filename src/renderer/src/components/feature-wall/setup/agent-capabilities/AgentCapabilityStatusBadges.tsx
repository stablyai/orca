import { Check } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  getAgentCapabilityStatusClassName,
  type AgentCapabilityInstallStatus
} from './agent-capability-setup-status'

export function AgentCapabilityStatus({
  status
}: {
  status: AgentCapabilityInstallStatus
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!status.label) {
    return null
  }
  return (
    <span className="mt-auto flex flex-col gap-1 pt-2 text-xs font-medium">
      {status.installed && status.tone !== 'unavailable' ? (
        <span className="flex items-center gap-1 text-muted-foreground">
          <Check aria-hidden className="size-3 shrink-0" />
          {t('auto.components.feature.wall.AgentCapabilitiesSetupAction.b8dc9dd8a2', 'Installed')}
        </span>
      ) : null}
      {status.tone !== 'ready' ? (
        <span className={getAgentCapabilityStatusClassName(status.tone)}>{status.label}</span>
      ) : null}
    </span>
  )
}
