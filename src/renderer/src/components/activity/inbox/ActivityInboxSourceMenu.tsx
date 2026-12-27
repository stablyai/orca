import React from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import type { ActivitySourceNode } from './activity-source-filter'
import { ActivityInboxFilterIcon } from './ActivityInboxFilterIcon'
import { ActivityInboxSourceFace } from './ActivityInboxSourceFace'

const keepOpen = (event: Event): void => event.preventDefault()

/** The Show menu: projects and their sessions, each ticked while its rows are listed. */
export function ActivityInboxSourceMenu({
  tree,
  hidden,
  onShownChange,
  onShowAll
}: {
  tree: readonly ActivitySourceNode[]
  hidden: ReadonlySet<string>
  onShownChange: (key: string, shown: boolean) => void
  onShowAll: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const hiding = hidden.size > 0
  const label = hiding
    ? t('activityInbox.sources.labelHiding', 'Show projects and sessions, some hidden')
    : t('activityInbox.sources.label', 'Show projects and sessions')
  const row = (
    source: Pick<ActivitySourceNode, 'key' | 'label' | 'count'> & {
      bot?: ActivitySourceNode['bot']
    },
    { indented = false, parentHidden = false } = {}
  ): React.JSX.Element => (
    <DropdownMenuCheckboxItem
      key={source.key}
      className={indented ? 'ml-4' : undefined}
      checked={!parentHidden && !hidden.has(source.key)}
      disabled={parentHidden}
      onSelect={keepOpen}
      onCheckedChange={(next) => onShownChange(source.key, next === true)}
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <ActivityInboxSourceFace source={source} />
      </span>
      {source.count > 0 ? (
        <span className="min-w-6 text-center text-2xs tabular-nums text-muted-foreground">
          {source.count}
        </span>
      ) : null}
    </DropdownMenuCheckboxItem>
  )
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label={label}
              className="relative shrink-0"
            >
              <ActivityInboxFilterIcon className="size-3" />
              {hiding ? (
                <span
                  aria-hidden
                  className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-foreground"
                />
              ) : null}
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {label}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        className="max-h-(--radix-dropdown-menu-content-available-height) w-72 overflow-y-auto scrollbar-sleek"
      >
        <DropdownMenuLabel>{t('activityInbox.sources.show', 'Show')}</DropdownMenuLabel>
        {tree.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('activityInbox.sources.none', 'Nothing to filter yet.')}
          </p>
        ) : null}
        {tree.map((project) => (
          <React.Fragment key={project.key}>
            {row(project)}
            {project.sessions.map((session) =>
              row(session, { indented: true, parentHidden: hidden.has(project.key) })
            )}
          </React.Fragment>
        ))}
        {hiding ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onShowAll}>
              {t('activityInbox.sources.showAll', 'Show all')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
