import React from 'react'
import { CalendarDays, FileText, FolderKanban, RefreshCw, UserRound } from 'lucide-react'

import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { Progress } from '@/components/ui/progress'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { translateUnassignedLabel } from '@/i18n/unassigned-label'
import type { LinearProjectDetail, LinearProjectSummary } from '#shared/linear/project-types'
import {
  linearProjectBacklogLabel,
  linearProjectDateLabel,
  linearProjectNoneLabel,
  linearProjectMetadataItems,
  linearProjectPriorityLabel,
  linearProjectProgressPercent,
  linearProjectUnknownText,
  type LinearProjectPresentation
} from './linear-project-presentation'
import {
  LinearProjectMetadataList,
  LinearProjectPropertyRow
} from './linear-project-overview-metadata'
import { LinearProjectColorMark } from './linear-project-table-content'

type LinearProjectOverviewContentProps = {
  project: LinearProjectDetail | LinearProjectSummary | null
  loading: boolean
  error?: string | null
}

export function LinearProjectOverviewContent({
  project,
  loading,
  error
}: LinearProjectOverviewContentProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const presentation = project as LinearProjectPresentation | null
  const progress = presentation ? linearProjectProgressPercent(presentation) : null
  const teams = linearProjectMetadataItems(presentation?.teams)
  const labels = linearProjectMetadataItems(presentation?.labels)
  const members = linearProjectMetadataItems(presentation?.members)
  const milestones = linearProjectMetadataItems(presentation?.milestones)
  const resources = linearProjectMetadataItems(presentation?.resources)
  const latestUpdate = linearProjectUnknownText(
    presentation?.latestUpdate ?? presentation?.lastUpdate
  )
  const body = presentation?.content || presentation?.description || presentation?.summary || ''

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4 scrollbar-sleek">
      {error ? (
        <div className="mb-3 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      ) : null}
      {loading && !project ? (
        <div className="space-y-3">
          <div className="h-5 w-1/3 animate-pulse rounded bg-muted/70" />
          <div className="h-24 animate-pulse rounded-md bg-muted/50" />
          <div className="h-40 animate-pulse rounded-md bg-muted/50" />
        </div>
      ) : presentation ? (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0 space-y-4">
            <section className="rounded-md border border-border/50 bg-muted/20 p-4">
              <div className="flex min-w-0 items-center gap-2">
                <LinearProjectColorMark project={presentation} />
                <h2 className="min-w-0 truncate text-base font-semibold text-foreground">
                  {presentation.name}
                </h2>
              </div>
              {body ? (
                <CommentMarkdown
                  content={body}
                  variant="document"
                  className="mt-4 text-sm leading-relaxed [&_h1]:text-[15px] [&_h2]:text-sm [&_h3]:text-sm"
                />
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">
                  {t(
                    'auto.components.linear.project.view.surfaces.bb5664d456',
                    'No project description.'
                  )}
                </p>
              )}
            </section>

            {progress !== null ? (
              <section className="rounded-md border border-border/50 bg-muted/20 p-4">
                <div className="mb-2 flex items-center justify-between text-sm">
                  <span className="font-medium text-foreground">
                    {t('auto.components.linear.project.view.surfaces.563501f191', 'Progress')}
                  </span>
                  <span className="text-muted-foreground">{progress}%</span>
                </div>
                <Progress value={Math.max(0, Math.min(100, progress))} />
                {typeof presentation.scope === 'number' ? (
                  <div className="mt-2 text-xs text-muted-foreground">
                    {t(
                      'auto.components.linear.project.view.surfaces.scopedIssueCount',
                      '{{count}} scoped issues',
                      { count: presentation.scope, defaultValue_one: '{{count}} scoped issue' }
                    )}
                  </div>
                ) : null}
              </section>
            ) : null}

            {milestones.length > 0 || resources.length > 0 || latestUpdate ? (
              <section className="rounded-md border border-border/50 bg-muted/20 p-4">
                <h3 className="text-sm font-medium text-foreground">
                  {t('auto.components.linear.project.view.surfaces.5d99315fb8', 'Planning')}
                </h3>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  <LinearProjectMetadataList
                    icon={<FolderKanban className="size-3.5" />}
                    label={t(
                      'auto.components.linear.project.view.surfaces.bb1405eff8',
                      'Milestones'
                    )}
                    items={milestones}
                  />
                  <LinearProjectMetadataList
                    icon={<FileText className="size-3.5" />}
                    label={t(
                      'auto.components.linear.project.view.surfaces.c8db98b73b',
                      'Resources'
                    )}
                    items={resources}
                  />
                  <LinearProjectMetadataList
                    icon={<RefreshCw className="size-3.5" />}
                    label={t(
                      'auto.components.linear.project.view.surfaces.0a6a5a7dd6',
                      'Latest update'
                    )}
                  >
                    {latestUpdate ? (
                      <CommentMarkdown
                        content={latestUpdate}
                        variant="document"
                        className="mt-2 text-sm"
                      />
                    ) : null}
                  </LinearProjectMetadataList>
                </div>
              </section>
            ) : null}
          </div>

          <aside className="min-w-0 space-y-3">
            <LinearProjectPropertyRow
              label={t('auto.components.linear.project.view.surfaces.9ddb58edbd', 'Status')}
              value={linearProjectUnknownText(presentation.status) ?? linearProjectBacklogLabel(t)}
            />
            <LinearProjectPropertyRow
              label={t('auto.components.linear.project.view.surfaces.f5ef24cf46', 'Health')}
              value={linearProjectUnknownText(presentation.health) ?? linearProjectNoneLabel(t)}
            />
            <LinearProjectPropertyRow
              label={t('auto.components.linear.project.view.surfaces.3be47aed6f', 'Priority')}
              value={linearProjectPriorityLabel(
                presentation.priority,
                presentation.priorityLabel,
                t
              )}
            />
            <LinearProjectPropertyRow
              label={t('auto.components.linear.project.view.surfaces.111bef9aa8', 'Lead')}
              value={linearProjectUnknownText(presentation.lead) ?? translateUnassignedLabel()}
              icon={<UserRound className="size-3.5" />}
            />
            <LinearProjectPropertyRow
              label={t('auto.components.linear.project.view.surfaces.3fb6473111', 'Start')}
              value={linearProjectDateLabel(presentation.startDate, t, intlLocale)}
              icon={<CalendarDays className="size-3.5" />}
            />
            <LinearProjectPropertyRow
              label={t('auto.components.linear.project.view.surfaces.25a2196732', 'Target')}
              value={linearProjectDateLabel(presentation.targetDate, t, intlLocale)}
              icon={<CalendarDays className="size-3.5" />}
            />
            <LinearProjectMetadataList
              label={t('auto.components.linear.project.view.surfaces.c5f79616c3', 'Teams')}
              items={teams}
            />
            <LinearProjectMetadataList
              label={t('auto.components.linear.project.view.surfaces.65bda65159', 'Members')}
              items={members}
            />
            <LinearProjectMetadataList
              label={t('auto.components.linear.project.view.surfaces.1748d3b9af', 'Labels')}
              items={labels}
            />
          </aside>
        </div>
      ) : (
        <div className="px-4 py-10 text-center text-sm text-muted-foreground">
          {t(
            'auto.components.linear.project.view.surfaces.e1fa97d21d',
            'Select a project to view its overview.'
          )}
        </div>
      )}
    </div>
  )
}
