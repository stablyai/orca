import { MousePointerClick } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'
import type { FleetHost } from '../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-contract'

/** Computer use the host offers its coordinator: ready, or offered but unusable now (why on hover). */
export function FleetComputerUseBadge({ host }: { host: FleetHost }): React.JSX.Element | null {
  const t = useTranslate()
  const offer = host.facts?.computerUse ?? null
  if (offer === null || offer.state === 'off') {
    return null
  }
  const ready = offer.state === 'ready'
  return (
    <Badge
      variant={ready ? 'secondary' : 'outline'}
      className="shrink-0"
      title={
        ready
          ? t('fleet.computerUse.readyHint', 'Workers placed here may use computer use.')
          : t('fleet.computerUse.unavailableHint', 'Offered, but not usable now: {{reason}}', {
              reason: offer.reason ?? t('fleet.notAvailable', 'not available')
            })
      }
    >
      <MousePointerClick className="mr-1 size-3" aria-hidden />
      {ready
        ? t('fleet.computerUse.ready', 'Computer use')
        : t('fleet.computerUse.unavailable', 'Computer use unavailable')}
    </Badge>
  )
}
