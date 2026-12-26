import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useHostFleetOpen } from './use-host-fleet-open'

/** A paired server's name in its sidebar header: while it advertises its fleet, a click opens
 *  Fleet on that host instead of folding the section. */
export function HostSectionHostName({
  environmentId,
  label,
  className
}: {
  environmentId: string | null
  label: string
  className: string
}): React.JSX.Element {
  if (!environmentId) {
    return <span className={className}>{label}</span>
  }
  return <FleetHostName environmentId={environmentId} label={label} className={className} />
}

function FleetHostName({
  environmentId,
  label,
  className
}: {
  environmentId: string
  label: string
  className: string
}): React.JSX.Element {
  const t = useTranslate()
  const { offer, open } = useHostFleetOpen(environmentId, label)
  if (offer === 'none') {
    return <span className={className}>{label}</span>
  }
  return (
    <button
      type="button"
      className={cn(className, 'cursor-pointer text-left hover:underline')}
      title={t('fleet.sidebar.openOf', 'Fleet of {{name}}', { name: label })}
      data-host-fleet-name={environmentId}
      onClick={(event) => {
        event.stopPropagation()
        open()
      }}
      // The header folds on Enter and Space; this button's own press must not reach it.
      onKeyDown={(event) => event.stopPropagation()}
    >
      {label}
    </button>
  )
}
