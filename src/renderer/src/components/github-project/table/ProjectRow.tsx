import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import React from 'react'
import { ExternalLink, Play } from 'lucide-react'
import { SendToBotMenuItem, TaskStartSplit } from '@/components/bots/send-to-bot/TaskStartSplit'
import { githubSendTarget } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import ColumnResizeHandle, { type GetPairWidths } from './ColumnResizeHandle'
import type { ResizeColumnPair } from './column-widths'
import ProjectCell from '../cells/ProjectCell'
import type {
  GitHubIssueType,
  GitHubProjectField,
  GitHubProjectFieldMutationValue,
  GitHubProjectRow as GitHubProjectRowType
} from '#shared/github/projects/project-types'
import { useTranslate } from '@/i18n/use-translate'

const PROJECT_FROZEN_COLUMN_SURFACE_CLASS =
  '[background:color-mix(in_srgb,var(--muted)_50%,var(--background))]'
const PROJECT_FROZEN_COLUMN_HOVER_SURFACE_CLASS =
  'group-hover/project-row:[background:color-mix(in_srgb,var(--accent)_60%,var(--background))]'

type Props = {
  row: GitHubProjectRowType
  fields: GitHubProjectField[]
  getPairWidths: GetPairWidths
  onResizeColumn: ResizeColumnPair
  editable: boolean
  onOpenDialog?: () => void
  onEditField?: (fieldId: string, value: GitHubProjectFieldMutationValue | null) => void
  onEditAssignees?: (add: string[], remove: string[]) => void
  onEditLabels?: (add: string[], remove: string[]) => void
  onEditIssueType?: (issueType: GitHubIssueType | null) => void
  onStartWork?: () => void
  onOpenInBrowser?: () => void
  sourceHost?: string
  sourceTarget: RuntimeClientTarget
  hasReachableBot: boolean
}

export default function ProjectRow({
  row,
  fields,
  getPairWidths,
  onResizeColumn,
  editable,
  onOpenDialog,
  onEditField,
  onEditAssignees,
  onEditLabels,
  onEditIssueType,
  onStartWork,
  onOpenInBrowser,
  sourceHost,
  sourceTarget,
  hasReachableBot
}: Props): React.JSX.Element {
  const t = useTranslate()
  const disabled = row.itemType === 'REDACTED'
  // Drafts lack a navigable URL/number; expose their body on hover without fetching GitHub details.
  const draftBody =
    row.itemType === 'DRAFT_ISSUE' && row.content.body && row.content.body.trim().length > 0
      ? row.content.body
      : null
  const { number, url, title } = row.content
  const sendTarget =
    hasReachableBot && number != null && url
      ? githubSendTarget({ url, number, title }, 'project')
      : null
  const rowInner = (
    <div
      className={cn(
        'group group/project-row grid min-h-10 items-stretch gap-3 border-b border-border/30 px-3 hover:bg-accent/60',
        disabled && 'opacity-60'
      )}
      style={{ gridTemplateColumns: 'inherit' }}
    >
      {fields.map((f, idx) => {
        const next = fields[idx + 1]
        const frozen = idx < 2
        return (
          <div
            key={f.id}
            className={cn(
              'flex min-w-0 items-stretch',
              !frozen && 'relative z-0',
              frozen &&
                cn(
                  idx === 0 ? 'z-20' : 'z-10',
                  'relative before:absolute before:-left-3 before:top-0 before:bottom-0 before:w-3 before:bg-inherit',
                  PROJECT_FROZEN_COLUMN_SURFACE_CLASS,
                  PROJECT_FROZEN_COLUMN_HOVER_SURFACE_CLASS
                ),
              idx === 1 && 'border-r border-border/40'
            )}
            style={
              frozen ? { transform: 'translateX(var(--project-scroll-left, 0px))' } : undefined
            }
          >
            <div className="flex min-w-0 flex-1 items-stretch overflow-hidden">
              <ProjectCell
                row={row}
                field={f}
                editable={editable}
                onEditField={onEditField}
                onEditAssignees={onEditAssignees}
                onEditLabels={onEditLabels}
                onEditIssueType={onEditIssueType}
                onOpenDialog={f.dataType === 'TITLE' ? onOpenDialog : undefined}
                sourceHost={sourceHost}
                sourceTarget={sourceTarget}
              />
            </div>
            {next ? (
              <ColumnResizeHandle
                columnIndex={idx}
                fieldId={f.id}
                nextFieldId={next.id}
                getPairWidths={getPairWidths}
                onResize={onResizeColumn}
              />
            ) : null}
          </div>
        )
      })}
      <div
        className={cn(
          'flex items-center justify-end gap-1 can-hover:opacity-0 transition group-hover:opacity-100 has-[:focus-visible]:opacity-100',
          // The pointer leaves the row for the menu; its control stays drawn above it.
          sendTarget && 'has-[[data-state=open]]:opacity-100'
        )}
      >
        {row.content.url ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onOpenInBrowser}
                aria-label={t(
                  'auto.components.github.project.ProjectRow.e12be8b4d4',
                  'Open in GitHub'
                )}
                className="rounded p-1 hover:bg-muted"
              >
                <ExternalLink className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent>
              {t('auto.components.github.project.ProjectRow.e12be8b4d4', 'Open in GitHub')}
            </TooltipContent>
          </Tooltip>
        ) : null}
        {!disabled && row.itemType !== 'DRAFT_ISSUE' && row.content.number != null ? (
          <TaskStartSplit
            variant="ghost-on-accent"
            size="chip"
            className="h-auto w-4"
            surface="quiet-row"
            chevronClassName="size-3"
            menuLabel={t('bots.sendTask.moreWorkspaceActions', 'More workspace actions')}
            menu={sendTarget ? <SendToBotMenuItem target={sendTarget} /> : null}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={onStartWork}
                  aria-label={t(
                    'auto.components.github.project.ProjectRow.75b5d816e3',
                    'Start work'
                  )}
                  className={cn(
                    'rounded p-1',
                    sendTarget ? 'hover:bg-foreground/10' : 'hover:bg-muted'
                  )}
                >
                  <Play className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {t('auto.components.github.project.ProjectRow.75b5d816e3', 'Start work')}
              </TooltipContent>
            </Tooltip>
          </TaskStartSplit>
        ) : null}
      </div>
    </div>
  )

  if (draftBody) {
    return (
      <HoverCard openDelay={150}>
        {/* Focus returns to the title when the draft's panel closes; only hover previews it. */}
        <HoverCardTrigger asChild onFocus={(event) => event.preventDefault()}>
          {rowInner}
        </HoverCardTrigger>
        <HoverCardContent
          align="start"
          sideOffset={4}
          className="max-h-80 w-96 overflow-y-auto whitespace-pre-wrap text-xs scrollbar-sleek"
        >
          {draftBody}
        </HoverCardContent>
      </HoverCard>
    )
  }
  return rowInner
}
