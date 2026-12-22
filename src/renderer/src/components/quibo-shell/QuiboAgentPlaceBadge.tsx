import type React from 'react'
import { Badge } from '@/components/ui/badge'
import { useTranslate } from '@/i18n/use-translate'

/** Local: runs on one of the user's computers. Cloud: a `claude --cloud` session. */
export function QuiboAgentPlaceBadge({ place }: { place: 'local' | 'cloud' }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge variant="hostContext">
      {place === 'cloud'
        ? t('quibo.shell.agents.placeCloud', 'Cloud')
        : t('quibo.shell.agents.placeLocal', 'Local')}
    </Badge>
  )
}
