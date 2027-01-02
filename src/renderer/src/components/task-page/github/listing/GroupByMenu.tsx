import { Rows3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { RAIL_PAGE_HIDE_NARROW } from '@/components/rail-page/RailPageHeader'
import { useTranslate } from '@/i18n/use-translate'
import { getGitHubPRGroupOptions } from '../../task-page-localized-options'
import { isGitHubPRGroupBy, type GitHubPRGroupBy } from './github-pr-list-view-storage'

export function TaskPageGitHubGroupByMenu({
  value,
  onValueChange
}: {
  value: GitHubPRGroupBy
  onValueChange: (value: GitHubPRGroupBy) => void
}): React.JSX.Element {
  const t = useTranslate()
  const options = getGitHubPRGroupOptions()
  const label = t('auto.components.TaskPage.prGroupBy', 'Group by')
  const active = value === 'none' ? null : options.find((option) => option.id === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="toolbar"
          aria-label={
            active
              ? t('auto.components.TaskPage.prGroupByValue', 'Group by: {{value}}', {
                  value: active.label
                })
              : label
          }
        >
          <Rows3 className="size-3.5" />
          <span className={RAIL_PAGE_HIDE_NARROW}>{label}</span>
          {active ? (
            <span className="inline-flex h-4 items-center rounded-full bg-muted px-1.5 text-3xs font-semibold text-foreground">
              {active.label}
            </span>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(next) => {
            if (isGitHubPRGroupBy(next)) {
              onValueChange(next)
            }
          }}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
