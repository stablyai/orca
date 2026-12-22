import { cn } from '@/lib/class-names'
import type { PluginDeclarativeProps } from '../../../../shared/plugins/declarative/plugin-declarative-catalog'

const DOTS = {
  success: 'bg-status-success',
  warning: 'bg-status-warning',
  danger: 'bg-destructive',
  accent: 'bg-primary'
}

/** A plugin table row's status, drawn before its first cell. */
export function PluginTableRowToneDot({
  tone
}: {
  tone: PluginDeclarativeProps<'Table'>['rows'][number]['tone']
}): React.JSX.Element | null {
  if (!tone || tone === 'neutral') {
    return null
  }
  return <span aria-hidden className={cn('mr-1.5 size-1.5 shrink-0 rounded-full', DOTS[tone])} />
}
