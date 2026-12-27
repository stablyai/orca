import React from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { ACTIVITY_SOURCE_LEVELS } from '#shared/agent-status/presentation/activity-hidden-sources'
import type { ActivitySourceNode } from './activity-source-tree'
import { ActivityInboxFilterIcon } from './ActivityInboxFilterIcon'
import type { ActivitySourceFilter } from './use-activity-source-filter'
import { ActivityInboxSourceFace } from './ActivityInboxSourceFace'

const keepOpen = (event: Event): void => event.preventDefault()

/** The Show menu: the level sources are listed at, then each source, ticked while its rows are listed. */
export function ActivityInboxSourceMenu({
  filter
}: {
  filter: Pick<
    ActivitySourceFilter,
    'tree' | 'hidden' | 'level' | 'setLevel' | 'setShown' | 'showAll'
  >
}): React.JSX.Element {
  const { tree, hidden, level, setLevel, setShown, showAll } = filter
  const t = useTranslate()
  const hiding = hidden.size > 0
  const label = hiding
    ? t('activityInbox.sources.labelHiding', 'Show projects and sessions, some hidden')
    : t('activityInbox.sources.label', 'Show projects and sessions')
  const levelLabels = {
    group: t('activityInbox.sources.levelGroup', 'Group'),
    project: t('activityInbox.sources.levelProject', 'Project'),
    workspace: t('activityInbox.sources.levelWorkspace', 'Workspace'),
    session: t('activityInbox.sources.levelSession', 'Session')
  }
  const rows = (nodes: readonly ActivitySourceNode[], parentHidden: boolean): React.ReactNode =>
    nodes.map((source) => (
      <React.Fragment key={source.key}>
        <DropdownMenuCheckboxItem
          checked={!parentHidden && !hidden.has(source.key)}
          disabled={parentHidden}
          onSelect={keepOpen}
          onCheckedChange={(next) => setShown(source.key, next === true)}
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
        {source.children.length > 0 ? (
          <div className="pl-4">
            {rows(source.children, parentHidden || hidden.has(source.key))}
          </div>
        ) : null}
      </React.Fragment>
    ))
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
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>{t('activityInbox.sources.listBy', 'List by')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(value) => {
            const next = ACTIVITY_SOURCE_LEVELS.find((known) => known === value)
            if (next) {
              setLevel(next)
            }
          }}
        >
          {ACTIVITY_SOURCE_LEVELS.map((entry) => (
            <DropdownMenuRadioItem key={entry} value={entry} onSelect={keepOpen}>
              {levelLabels[entry]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('activityInbox.sources.show', 'Show')}</DropdownMenuLabel>
        {tree.length === 0 ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('activityInbox.sources.none', 'Nothing to filter yet.')}
          </p>
        ) : null}
        {rows(tree, false)}
        {hiding ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={showAll}>
              {t('activityInbox.sources.showAll', 'Show all')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
