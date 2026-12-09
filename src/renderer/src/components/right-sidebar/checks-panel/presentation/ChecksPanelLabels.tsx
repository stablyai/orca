import {
  GitHubLabelChips,
  ProjectLabelChip
} from '@/components/github-project/cells/ProjectCellValueEditors'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import type { PRInfo } from '../../../../../../shared/github/pull-requests/pull-request-types'

const INLINE_LIMIT = 8

export function ChecksPanelLabels({ labels }: Pick<PRInfo, 'labels'>): React.JSX.Element | null {
  const t = useTranslate()
  if (!labels || labels.length <= INLINE_LIMIT) {
    return <GitHubLabelChips labels={labels} />
  }
  const label = t('auto.components.TaskPage.d0ca4aa1d0', 'Labels')
  return (
    <div className="flex flex-wrap gap-1">
      {labels.slice(0, INLINE_LIMIT).map((item) => (
        <ProjectLabelChip key={item.name} label={item} />
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost-muted-inset" size="chip-padded">
            +{labels.length - INLINE_LIMIT}
            <span className="sr-only"> {label}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          aria-label={label}
          wheelScroll
          className="w-64 max-w-(--radix-popover-content-available-width)"
        >
          <div tabIndex={0} className="max-h-48 overflow-y-auto p-2 scrollbar-sleek">
            <GitHubLabelChips labels={labels.slice(INLINE_LIMIT)} />
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}
