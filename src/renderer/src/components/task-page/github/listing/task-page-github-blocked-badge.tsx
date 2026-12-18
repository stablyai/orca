import React from 'react'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'

export function TaskPageGitHubBlockedBadge({
  item
}: {
  item: Pick<GitHubWorkItem, 'type' | 'state' | 'openBlockerCount'>
}): React.JSX.Element | null {
  const t = useTranslate()
  const count = item.openBlockerCount
  if (item.type !== 'issue' || item.state !== 'open' || !count) {
    return null
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="warning" className="px-1.5 py-0 text-3xs leading-none">
          {t('auto.components.TaskPage.blockedBadge', 'Blocked')}
        </Badge>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {t('auto.components.TaskPage.blockedByOpenIssues', 'Blocked by {{count}} open issues', {
          count,
          defaultValue_one: 'Blocked by {{count}} open issue'
        })}
      </TooltipContent>
    </Tooltip>
  )
}
