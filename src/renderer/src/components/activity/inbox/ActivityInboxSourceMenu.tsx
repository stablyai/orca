import React from 'react'
import { SlidersHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  ACTIVITY_SOURCE_LEVELS,
  normalizeActivitySourceLevel
} from '#shared/agent-status/presentation/agents-view-thread-filters'
import { hiddenActivitySourceRows } from './activity-source-rows'
import { activitySourceTree, type ActivitySourceNode } from './activity-source-tree'
import { ActivityInboxMenuTrigger } from './ActivityInboxMenuTrigger'
import { ActivityInboxSourceFace } from './ActivityInboxSourceFace'
import { useActivitySourceNaming, type ActivitySourceFilter } from './use-activity-source-filter'

type MenuFilter = Pick<
  ActivitySourceFilter,
  'rows' | 'bots' | 'hidden' | 'level' | 'setLevel' | 'setShown' | 'showAll'
>

const keepOpen = (event: Event): void => event.preventDefault()
const getAppStoreState = (): AppState => useAppStore.getState()

function ActivityInboxSourceRows({ filter }: { filter: MenuFilter }): React.JSX.Element {
  const { rows, bots, hidden, level, setShown } = filter
  const t = useTranslate()
  const naming = useActivitySourceNaming(bots)
  const tree = activitySourceTree(
    rows,
    hiddenActivitySourceRows(getAppStoreState(), bots, hidden),
    hidden,
    level,
    naming
  )
  const list = (nodes: readonly ActivitySourceNode[], parentHidden: boolean): React.ReactNode =>
    nodes.map((source) => {
      const isHidden = source.keys.some((key) => hidden.has(key))
      return (
        <React.Fragment key={source.key}>
          <DropdownMenuCheckboxItem
            checked={!parentHidden && !isHidden}
            disabled={parentHidden}
            onSelect={keepOpen}
            onCheckedChange={(next) => setShown(source.keys, next === true)}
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
            <div className="pl-4">{list(source.children, parentHidden || isHidden)}</div>
          ) : null}
        </React.Fragment>
      )
    })
  return tree.length === 0 ? (
    <p className="px-2 py-1.5 text-xs text-muted-foreground">
      {t('activityInbox.sources.none', 'Nothing to filter yet.')}
    </p>
  ) : (
    <>{list(tree, false)}</>
  )
}

export function ActivityInboxSourceMenu({ filter }: { filter: MenuFilter }): React.JSX.Element {
  const { hidden, level, setLevel, showAll } = filter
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
  return (
    <DropdownMenu>
      <ActivityInboxMenuTrigger
        label={label}
        active={hiding}
        icon={SlidersHorizontal}
        className="shrink-0"
      />
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>{t('activityInbox.sources.listBy', 'List by')}</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={level}
          onValueChange={(value) => setLevel(normalizeActivitySourceLevel(value))}
        >
          {ACTIVITY_SOURCE_LEVELS.map((entry) => (
            <DropdownMenuRadioItem key={entry} value={entry} onSelect={keepOpen}>
              {levelLabels[entry]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t('activityInbox.sources.show', 'Show')}</DropdownMenuLabel>
        <ActivityInboxSourceRows filter={filter} />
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
