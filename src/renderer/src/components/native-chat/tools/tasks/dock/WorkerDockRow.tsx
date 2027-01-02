import { MiddleEllipsisLabel } from '@/components/new-workspace/run-target/MiddleEllipsisLabel'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionCommandDetailTuple } from '#shared/agent-session/background-tasks/agent-session-command-details'
import { memo, useId, useState } from 'react'
import { cn } from '@/lib/class-names'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { WorkerDockRowAction } from './WorkerDockRowAction'
import { WorkerDockRowDetail } from './WorkerDockRowDetail'
import { WorkerDockWorkflowTree } from './WorkerDockWorkflowTree'
import type { WorkflowRunView } from '#shared/agent-status/presentation/workflow-run-view'
import type { WorkerDockExpandedDetail } from './worker-dock-open'
import { WorkerDockRowHoverCard, type WorkerDockRowDetails } from './WorkerDockRowHoverCard'
import { WorkerDockRowLine, WorkerDockWorkflowProgress } from './WorkerDockRowLine'
import { WorkerDockGlyph } from './WorkerDockGlyph'
import {
  workerDockLoadingWords,
  workerDockRowWords,
  type WorkerDockRowWords
} from './worker-dock-row-words'
import { useWorkerDockLiveTool } from './use-worker-dock-live-tool'
import { workerDockGlyph } from './worker-dock-card-order'
import { ChevronRight } from 'lucide-react'
import { WorkerDockRowTime } from './WorkerDockRowTime'
import { useProgressNoteAge } from '@/lib/orchestration-progress-note-label'
import {
  NativeChatEventIcon,
  type NativeChatEventBadge
} from '../../../messages/events/NativeChatEventRow'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { ActivityRowButton } from '@/components/bots/work/ActivityRowButton'
import type { WorkerDockEntry } from '#shared/orchestration/dock/worker-dock'
import { workerDockActivityBadge } from '#shared/orchestration/workers/worker-activity-badge'

export type WorkerDockRowView = WorkerDockEntry & {
  retired?: boolean
  providerId?: string
  /** A modern command row's exact child invocation, pinned when its dialog opens. */
  commandDetail?: AgentSessionCommandDetailTuple
  /** The open question a needs-you worker asked: the row's title while it waits. */
  question?: string
  /** A workflow run with a progress snapshot: its row opens the tree in place. */
  workflow?: WorkflowRunView
  /** What a provider's agent does now, or what it said last. */
  activity?: string
  /** What it runs on and has used. */
  facts?: string
  /** Work that is over: it never counts beside work still listed as open. */
  ended?: boolean
  /** A press has nothing to open or expand. */
  opensNothing?: boolean
  /** It ended before the user's latest send. */
  seen?: boolean
}

/** What the user opened in workflow trees, held by the list so windowing never forgets it. */
export type WorkerDockOpenState = {
  get: (key: string) => boolean | undefined
  set: (key: string, open: boolean) => void
}

function workerDockBadge(row: WorkerDockRowView): NativeChatEventBadge {
  switch (workerDockGlyph(row)) {
    case 'ask':
      return 'needs-input'
    case 'running':
      return 'running'
    case 'failed':
      return 'failed'
    case 'queued':
      return 'queued'
    case 'done':
      return 'done'
  }
}

/** The status mark: a worker's agent icon with its badge, any other row's glyph. */
function WorkerDockRowMark({ row }: { row: WorkerDockRowView | undefined }) {
  if (row?.kind === 'worker') {
    return (
      <NativeChatEventIcon
        badge={workerDockActivityBadge(row) ?? workerDockBadge(row)}
        staticWorkingBadge
        badgeClassName={cn(
          !row.opensNothing && 'group-hover/worker:bg-accent group-focus-within/worker:bg-accent'
        )}
      >
        <AgentTypeIcon agentType={row.agent ?? null} size={14} />
      </NativeChatEventIcon>
    )
  }
  return (
    <WorkerDockGlyph
      glyph={row && row.workflow?.state !== 'stopped' ? workerDockGlyph(row) : 'queued'}
    />
  )
}

// Plain functions: the line lays itself out by whether there is any detail.

function workflowLineDetail(
  run: NonNullable<WorkerDockRowWords['run']>,
  treeOpen: boolean
): React.ReactNode {
  // Open, the tree says which phase the run is in, so the title keeps the room.
  const place = treeOpen ? run.status : run.visible
  return run.failed || place ? (
    // The failure count comes first, so it is never what is cut.
    <>
      {run.failed ? <span className="text-destructive">{run.failed}</span> : null}
      <span className="@max-[24rem]/dock-row:hidden">
        {run.failed && place ? ' · ' : null}
        {place}
      </span>
    </>
  ) : null
}

/** Only the state is red; the reason reads as text. */
function failureLineDetail(state: string, reason: string): React.ReactNode {
  return (
    <>
      <span className="text-destructive">{state}</span> · {reason}
    </>
  )
}

/** The age, and a workflow run's open mark beside it. */
function WorkerDockRowMeta({
  hasModel,
  row,
  visible,
  treeOpen
}: {
  row: WorkerDockRowView
  hasModel: boolean
  visible: boolean
  treeOpen: boolean
}) {
  return (
    <span
      className={cn(
        'flex items-center gap-1',
        row.workflow && 'justify-end @min-[24rem]/dock-row:min-w-24',
        !row.workflow && hasModel && 'min-w-6 justify-end'
      )}
    >
      <WorkerDockRowTime row={row} visible={visible} />
      {row.workflow ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-3 transition-transform duration-200 motion-reduce:transition-none',
            treeOpen && 'rotate-90'
          )}
        />
      ) : null}
    </span>
  )
}

/** One panel row on one line: status mark, title, what adds to them (WorkerDockRowWords) and age;
 *  hovering shows the rest. On hover or focus Stop or Clear cover the age. A row whose details have not
 *  arrived yet keeps the same button, so focus on it survives their arrival. */
export const WorkerDockRow = memo(function WorkerDockRow({
  id,
  row,
  mixed,
  visible,
  pending,
  expandedDetail,
  opened,
  onOpen,
  onAction
}: {
  /** The identity's id, for a row whose details are still loading. */
  id?: string
  row: WorkerDockRowView | undefined
  mixed: boolean
  visible: boolean
  pending: boolean
  expandedDetail?: WorkerDockExpandedDetail | null
  opened?: WorkerDockOpenState
  /** `agentId`: one agent inside the row's workflow run. */
  onOpen: (row: WorkerDockRowView, opener: HTMLElement, agentId?: string) => void
  onAction: (row: WorkerDockRowView, action: 'stop' | 'clear') => void
}) {
  const t = useTranslate()
  const detailId = useId()
  const [wasExpanded, setWasExpanded] = useState(false)
  if (expandedDetail && !wasExpanded) {
    setWasExpanded(true)
  }
  const rowId = row?.id ?? id ?? ''
  const workflow = row?.workflow
  const treeOpen = workflow !== undefined && opened?.get(rowId) === true
  const noteAge = useProgressNoteAge(row?.progressUpdatedAt)
  const liveTool = useWorkerDockLiveTool(row)
  const doing = row?.activity ?? liveTool
  const words = row
    ? workerDockRowWords(t, row, { mixed, expanded: Boolean(expandedDetail), doing, noteAge })
    : workerDockLoadingWords(t)
  const { run, lead, failure, detail, subagentModel } = words
  const lineDetail = run
    ? workflowLineDetail(run, treeOpen)
    : failure && lead
      ? failureLineDetail(lead, failure)
      : detail
  const hasMoreToSay = detail || words.facts || (workflow && !treeOpen)
  const details: WorkerDockRowDetails | null =
    row && !expandedDetail && hasMoreToSay
      ? {
          ...words.card,
          time: <WorkerDockRowTime row={row} visible={visible} />,
          run: treeOpen ? undefined : workflow
        }
      : null
  return (
    <div
      data-worker-dock-row={rowId}
      data-worker-dock-state={row?.state ?? 'loading'}
      data-worker-dock-expanded={expandedDetail ? 'true' : undefined}
      className={cn(
        '@container/dock-row min-w-0 rounded-md text-foreground',
        expandedDetail && 'bg-accent/40'
      )}
    >
      <div
        // `isolate` keeps the status mark's z-index (below) inside this row header.
        className={cn(
          'group/worker relative isolate flex min-w-0 rounded-md',
          !row?.opensNothing && 'hover:bg-accent has-focus-visible:bg-accent'
        )}
      >
        {/* The open button stretches over the row header, so a press anywhere there opens or toggles it. */}
        <WorkerDockRowHoverCard details={details}>
          <ActivityRowButton
            data-worker-dock-open={rowId}
            aria-label={words.label}
            aria-description={doing || undefined}
            aria-disabled={row && !row.opensNothing ? undefined : true}
            aria-expanded={workflow ? treeOpen : wasExpanded ? Boolean(expandedDetail) : undefined}
            aria-controls={expandedDetail || treeOpen ? detailId : undefined}
            className={cn(
              expandedDetail && 'pb-1 pt-2',
              'after:absolute after:inset-0 after:rounded-md focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring'
            )}
            onClick={(event) => {
              if (workflow) {
                opened?.set(rowId, !treeOpen)
              } else if (row && !row.opensNothing) {
                onOpen(row, event.currentTarget)
              }
            }}
            icon={
              // Painted over the row's hover fill. Decorative: a press reaches the row.
              <span className="pointer-events-none relative z-20 flex h-5 w-3 items-center justify-center">
                <WorkerDockRowMark row={row} />
              </span>
            }
            title={
              <WorkerDockRowLine
                title={
                  // A command reads as mono; a loading row is muted.
                  <span
                    className={cn(
                      // The shared row's 13px, following the chat's label size.
                      'text-[length:calc(var(--chat-ui-size,14px)*13/14)]',
                      row?.kind === 'command' && 'font-mono text-xs font-normal',
                      !row && 'text-muted-foreground'
                    )}
                  >
                    {words.title}
                  </span>
                }
                detail={lineDetail}
                end={
                  workflow ? (
                    <WorkerDockWorkflowProgress run={workflow} />
                  ) : subagentModel ? (
                    <span
                      data-worker-dock-subagent-model=""
                      className="flex max-w-36 text-right text-2xs font-normal text-muted-foreground @max-[22rem]/dock-row:max-w-28"
                    >
                      <MiddleEllipsisLabel text={subagentModel} />
                    </span>
                  ) : null
                }
              />
            }
            meta={
              row && (row.changedAt !== null || workflow) ? (
                <WorkerDockRowMeta
                  hasModel={Boolean(subagentModel)}
                  row={row}
                  visible={visible}
                  treeOpen={treeOpen}
                />
              ) : undefined
            }
            // Hidden while Stop or Clear shows over it, so a wide age never peeks out beside the action.
            metaClassName={
              pending
                ? 'group-has-[[data-worker-dock-action]]/worker:invisible'
                : 'group-[:hover:has([data-worker-dock-action])]/worker:invisible group-[:focus-within:has([data-worker-dock-action])]/worker:invisible [@media(pointer:coarse)]:group-has-[[data-worker-dock-action]]/worker:invisible'
            }
          />
        </WorkerDockRowHoverCard>
        {/* Over the age on hover or focus, so at rest the title has the row's whole width. At rest it
            is transparent and takes no presses (a press there opens the row), but stays in the
            accessibility tree and the tab order; focus inside the row shows it. */}
        <div
          data-worker-dock-hover=""
          className={cn(
            // Empty (no action applies), it draws nothing, so it never covers the age.
            'pointer-events-none absolute right-1.5 flex items-center gap-1 rounded-[4px] bg-accent pl-1 [&:not(:has(button,svg))]:hidden',
            // Centered, so a touch-sized action stays inside the row.
            'top-1/2 -translate-y-1/2',
            pending
              ? 'opacity-100 [&>*]:pointer-events-auto'
              : // Takes presses whenever it shows. Hover is not gated on (hover: hover): Linux can report
                // hover: none with a mouse attached, and the action would then be focus-only.
                'opacity-0 group-[:hover]/worker:opacity-100 group-[:hover]/worker:[&>[data-worker-dock-action-box]]:pointer-events-auto group-focus-within/worker:opacity-100 group-focus-within/worker:[&>[data-worker-dock-action-box]]:pointer-events-auto [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:[&>[data-worker-dock-action-box]]:pointer-events-auto'
          )}
        >
          {row && !expandedDetail ? (
            <WorkerDockRowAction row={row} pending={pending} onAction={onAction} />
          ) : null}
        </div>
      </div>
      {workflow ? (
        <Collapsible open={treeOpen}>
          <CollapsibleContent animation="height" className="relative" inert={!treeOpen}>
            <WorkerDockWorkflowTree
              id={detailId}
              run={workflow}
              error={row?.reason ?? null}
              openPhases={(index) => opened?.get(`${rowId}\0${index}`)}
              onTogglePhase={(index, open) => opened?.set(`${rowId}\0${index}`, open)}
              showsAll={(index) => opened?.get(`${rowId}\0${index}\0all`) === true}
              onToggleAll={(index, all) => opened?.set(`${rowId}\0${index}\0all`, all)}
              visible={visible}
              onOpenAgent={(agentId, opener) => row && onOpen(row, opener, agentId)}
            />
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      {expandedDetail && row ? (
        <WorkerDockRowDetail
          id={detailId}
          row={row}
          detail={expandedDetail}
          pending={pending}
          onAction={onAction}
        />
      ) : null}
    </div>
  )
})
