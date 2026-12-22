import type React from 'react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'

/** An agent that holds its ticket but waits for a person. With a count, how many do. */
export function QuiboAgentWaitingBadge({ count }: { count?: number }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge variant="compactWarning" className="min-h-4">
      {count === undefined
        ? t('quibo.shell.agents.waiting', 'Waiting')
        : t('quibo.shell.agents.waitingCount', '{{count}} waiting', { count })}
    </Badge>
  )
}
