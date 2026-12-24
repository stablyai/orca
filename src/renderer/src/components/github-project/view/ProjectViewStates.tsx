import React from 'react'
import {
  CalendarDays,
  ExternalLink,
  KanbanSquare,
  Map as MapIcon,
  Table as TableIcon
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { GhAuthErrorHelp } from '../auth-errors/GhAuthErrorHelp'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'
import {
  isRenderableProjectViewLayout,
  type GitHubProjectViewSummary
} from '../../../../../shared/github/projects/project-types'

import type { GitHubProjectViewError } from '../../../../../shared/github/projects/project-result-types'
import type { VisibleProjectTable } from './project-row-filtering'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

const ORCA_FEATURE_REQUEST_URL = 'https://github.com/stablyai/orca/issues/new'

export function ProjectViewTabStrip({
  views,
  calendarActive,
  onCalendar,
  activeViewId,
  onPick
}: {
  views: GitHubProjectViewSummary[]
  calendarActive: boolean
  onCalendar: () => void
  activeViewId: string | null
  onPick: (viewId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const roadmap = views.findLastIndex((view) => view.layout === 'ROADMAP_LAYOUT')
  const insertAfter = roadmap === -1 ? views.length - 1 : roadmap
  return (
    <div className="project-view-tab-strip flex min-h-[41px] min-w-0 flex-none items-end gap-1 overflow-x-auto overflow-y-hidden border-b border-border/50 bg-muted/20 px-3 pt-3">
      {views.map((view, index) => (
        <React.Fragment key={view.id}>
          <ProjectViewTab view={view} active={view.id === activeViewId} onPick={onPick} />
          {index === insertAfter && (
            <button
              type="button"
              data-project-calendar-tab
              onClick={onCalendar}
              aria-pressed={calendarActive}
              className={tabClass(calendarActive)}
            >
              <CalendarDays className="size-3.5 shrink-0 text-muted-foreground" />
              <span className={cn(calendarActive && 'font-medium')}>
                {t('projectViews.layout.calendar', 'Calendar')}
              </span>
            </button>
          )}
        </React.Fragment>
      ))}
    </div>
  )
}

function tabClass(active: boolean): string {
  return cn(
    'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-md border-x border-t px-3 py-1.5 text-xs',
    active
      ? '-mb-px border-border/60 bg-background text-foreground'
      : 'border-transparent text-muted-foreground hover:bg-background/40 hover:text-foreground'
  )
}

function ProjectViewTab({
  view,
  active,
  onPick
}: {
  view: GitHubProjectViewSummary
  active: boolean
  onPick: (viewId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const supported = isRenderableProjectViewLayout(view.layout)
  const layoutLabel =
    view.layout === 'BOARD_LAYOUT'
      ? t('projectViews.layout.board', 'Board')
      : view.layout === 'ROADMAP_LAYOUT'
        ? t('projectViews.layout.roadmap', 'Roadmap')
        : view.layout === 'TABLE_LAYOUT'
          ? t('projectViews.layout.table', 'Table')
          : formatUnknownLayout(view.layout)
  const Icon =
    view.layout === 'BOARD_LAYOUT'
      ? KanbanSquare
      : view.layout === 'ROADMAP_LAYOUT'
        ? MapIcon
        : TableIcon
  const tab = (
    <button
      type="button"
      disabled={!supported}
      onClick={() => onPick(view.id)}
      title={
        supported
          ? view.name
          : t(
              'auto.components.github.project.ProjectViewWrapper.2edf5e7e77',
              "{{value0}} — Orca doesn't support {{value1}} project views yet. File a feature request at {{value2}}.",
              { value0: view.name, value1: layoutLabel, value2: ORCA_FEATURE_REQUEST_URL }
            )
      }
      className={cn(
        tabClass(active),
        !supported &&
          'pointer-events-none cursor-not-allowed opacity-50 hover:bg-transparent hover:text-muted-foreground'
      )}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className={cn(active && 'font-medium')}>{view.name}</span>
    </button>
  )
  if (supported) {
    return tab
  }
  const message = t(
    'projectViews.unsupported.layoutNotSupported',
    "Orca doesn't support {{layout}} project views yet.",
    { layout: layoutLabel }
  )
  return (
    <HoverCard openDelay={200} closeDelay={100}>
      <HoverCardTrigger asChild>
        <span
          tabIndex={0}
          aria-label={t(
            'auto.components.github.project.ProjectViewWrapper.55de4fb57a',
            '{{value0}}. {{value1}} File a feature request at {{value2}}.',
            { value0: view.name, value1: message, value2: ORCA_FEATURE_REQUEST_URL }
          )}
          className="inline-flex shrink-0 cursor-not-allowed rounded-t-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          {tab}
        </span>
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" sideOffset={8} className="w-72 p-3">
        <div className="space-y-2">
          <p className="text-xs leading-5 text-muted-foreground">
            {message}{' '}
            {t(
              'projectViews.unsupported.switchLayout',
              'Switch to a Table, Board, or Roadmap view to work with this project in Orca.'
            )}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={(event) => openAppHttpLink(ORCA_FEATURE_REQUEST_URL, { event })}
          >
            {t(
              'auto.components.github.project.ProjectViewWrapper.4d2a77a119',
              'File feature request'
            )}
            <ExternalLink className="size-3" />
          </Button>
        </div>
      </HoverCardContent>
    </HoverCard>
  )
}

export function ProjectViewErrorState({
  error,
  totalCount,
  host,
  onOpenInGitHub
}: {
  error: GitHubProjectViewError
  totalCount?: number
  host?: string
  onOpenInGitHub?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (error.type === 'auth_required' || error.type === 'scope_missing') {
    return (
      <div className="flex flex-1 flex-col items-start gap-3 p-6 text-sm">
        <GhAuthErrorHelp
          error={error as GitHubProjectViewError & { type: 'auth_required' | 'scope_missing' }}
          host={host}
        />
        {onOpenInGitHub ? <OpenInGitHubButton onClick={onOpenInGitHub} /> : null}
      </div>
    )
  }
  let copy: string
  if (error.type === 'too_large') {
    copy =
      totalCount === undefined
        ? t(
            'projectViews.error.tooManyMatchesUnknown',
            'More than 500 items match. Use GitHub project search above to narrow the results.'
          )
        : t(
            'projectViews.error.tooManyMatches',
            '{{total}} items match. Use GitHub project search above to narrow the results to 500 items or fewer.',
            { total: totalCount }
          )
  } else if (error.type === 'not_found') {
    copy = t('projectViews.error.notFoundState', 'Could not find this project or view.')
  } else if (error.type === 'schema_drift') {
    copy = t('projectViews.error.schemaDrift', 'Could not read this project view.')
  } else {
    copy = projectViewErrorMessage(error, { host, totalCount }, t)
  }
  return (
    <div className="flex flex-1 flex-col items-start gap-3 p-6 text-sm">
      <div className="text-muted-foreground">{copy}</div>
      {onOpenInGitHub ? <OpenInGitHubButton onClick={onOpenInGitHub} /> : null}
    </div>
  )
}

function formatUnknownLayout(layout: string): string {
  const base = layout
    .replace(/_LAYOUT$/, '')
    .replaceAll('_', ' ')
    .toLowerCase()
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : layout
}

function OpenInGitHubButton({ onClick }: { onClick: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button size="sm" variant="outline" onClick={onClick}>
      <ExternalLink className="mr-1 size-3.5" />
      {t('auto.components.github.project.ProjectViewWrapper.23b87ba9f7', 'Open in GitHub')}
    </Button>
  )
}

export function ProjectTableSkeleton(): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      aria-busy="true"
      aria-label={t(
        'auto.components.github.project.ProjectViewWrapper.463f1205c0',
        'Loading project view'
      )}
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <div className="grid items-center gap-3 border-b border-border/60 bg-background/95 px-3 py-2">
        <div className="grid grid-cols-6 items-center gap-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="h-3 w-20 animate-pulse rounded bg-muted/70" />
          ))}
        </div>
      </div>
      <div className="divide-y divide-border/30">
        {Array.from({ length: 12 }).map((_, index) => (
          <div key={index} className="grid min-h-10 grid-cols-5 items-center gap-3 px-3 py-2">
            <div className="h-4 w-3/5 animate-pulse rounded bg-muted/70" />
            <div className="h-4 w-4/5 animate-pulse rounded bg-muted/70" />
            <div className="h-4 w-2/5 animate-pulse rounded-full bg-muted/60" />
            <div className="h-4 w-3/5 animate-pulse rounded bg-muted/60" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-muted/60" />
          </div>
        ))}
      </div>
    </div>
  )
}

/** Unfiltered empty results may be transient; blaming a nonexistent filter would imply data loss. */
export function ProjectItemsEmptyState({
  table
}: {
  table: VisibleProjectTable
}): React.JSX.Element {
  const t = useTranslate()
  if (table.hiddenRows) {
    const { unmatched, unselected } = table.hiddenRows
    return (
      <div className="flex min-h-[120px] flex-col items-center justify-center gap-1 p-6 text-center text-sm text-muted-foreground">
        {unmatched > 0 ? (
          <span>
            {t(
              'projectViews.empty.unmatchedRepos',
              "{{count}} items are hidden because their repositories aren't added to Orca or couldn't be matched to a GitHub remote.",
              {
                count: unmatched,
                defaultValue_one:
                  "{{count}} item is hidden because its repository isn't added to Orca or couldn't be matched to a GitHub remote."
              }
            )}
          </span>
        ) : null}
        {unselected > 0 ? (
          <span>
            {t(
              'projectViews.empty.unselectedRepos',
              "{{count}} items are hidden because their repositories aren't selected in Orca.",
              {
                count: unselected,
                defaultValue_one:
                  "{{count}} item is hidden because its repository isn't selected in Orca."
              }
            )}
          </span>
        ) : null}
      </div>
    )
  }
  if (table.selectedView.filter.trim().length > 0) {
    return (
      <div className="flex min-h-[120px] items-center justify-center p-6 text-center text-sm text-muted-foreground">
        {t(
          'auto.components.github.project.ProjectViewList.4f57d2e0b1',
          "No items match this view's filter."
        )}
      </div>
    )
  }
  return (
    <div className="flex min-h-[120px] flex-col items-center justify-center gap-1 p-6 text-center text-sm text-muted-foreground">
      <span>
        {t(
          'auto.components.github.project.ProjectViewStates.3b9c1d5e47',
          'This view has no items yet.'
        )}
      </span>
      <span className="text-xs">
        {t(
          'auto.components.github.project.ProjectViewStates.7e4a2f80c6',
          'Recently added items can take a while to appear.'
        )}
      </span>
    </div>
  )
}
