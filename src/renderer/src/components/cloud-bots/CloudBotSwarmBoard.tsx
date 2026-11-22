// A run's live swarm board (DESIGN 13.7): its tasks as steps, what each one starts from, each
// worker's attempt, blockers, the integration step, and the PR and merge. The server computes every
// state; the board only names them.
import React from 'react'
import {
  ArrowRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleX,
  FolderOpen,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Layers,
  Loader2
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { RunBoard } from '../../../../shared/cloud-bots/cloud-bots-board-wire'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import {
  cloudBotMergeIntentCopy,
  cloudBotPublicationCopy,
  cloudBotTaskStateLabel
} from './cloud-bot-run-copy'
import { shortSha } from './cloud-bot-run-actions'
import { swarmLineage, swarmSteps, type BoardTask } from './cloud-bot-swarm-layout'
import { cloudBotAttemptLine } from './cloud-bot-swarm-copy'
import { cloudBotsFailureCopy } from './cloud-bots-call'

export type CloudBotSwarmBoardActions = {
  /** Read-only files at the task's accepted commit (`inspect`). */
  showFiles?: (taskKey: string, sha: string) => void
  /** The task's workspace, when the caller may open it now (after a takeover). */
  openWorkspace?: (taskKey: string) => void
  canOpenWorkspace?: (taskKey: string) => boolean
}

const NO_ACTIONS: CloudBotSwarmBoardActions = {}

function StateIcon({ state }: { state: BoardTask['state'] }): React.JSX.Element {
  switch (state) {
    case 'succeeded':
    case 'no_code':
      return <CircleCheck className="size-3.5 text-status-success" />
    case 'failed':
      return <CircleX className="size-3.5 text-destructive" />
    case 'blocked':
      return <CircleAlert className="size-3.5 text-status-warning-text" />
    case 'dispatched':
    case 'running':
      return (
        <Loader2 className="size-3.5 animate-spin text-foreground motion-reduce:animate-none" />
      )
    case 'planned':
    case 'ready':
    case 'cancelled':
    case 'unknown':
      return <CircleDashed className="size-3.5 text-muted-foreground" />
  }
}

function LineageLine({
  task,
  tasks
}: {
  task: BoardTask
  tasks: readonly BoardTask[]
}): React.JSX.Element {
  const t = useTranslate()
  const lineage = swarmLineage(task, tasks)
  const titleOf = (key: string): string =>
    tasks.find((entry) => entry.taskKey === key)?.title ?? key
  // Tasks it waits on besides the one it starts from.
  const after = task.dependsOn.filter((key) => lineage.kind === 'base' || key !== lineage.taskKey)
  const from =
    lineage.kind === 'base'
      ? t('cloudBots.board.fromBase', 'Starts from the base commit')
      : lineage.sha
        ? t('cloudBots.board.fromTaskAt', 'Starts from {{task}} at {{sha}}', {
            task: lineage.title,
            sha: shortSha(lineage.sha)
          })
        : t('cloudBots.board.fromTask', 'Starts from {{task}} once it’s done', {
            task: lineage.title
          })
  return (
    <span className="flex min-w-0 items-start gap-1 text-xs text-muted-foreground">
      <GitBranch aria-hidden className="mt-0.5 size-3 shrink-0" />
      <span className="min-w-0 break-words">
        {from}
        {after.length
          ? ` · ${t('cloudBots.board.after', 'after {{tasks}}', {
              tasks: after.map(titleOf).join(', ')
            })}`
          : null}
      </span>
    </span>
  )
}

function TaskCard({
  task,
  tasks,
  now,
  actions
}: {
  task: BoardTask
  tasks: readonly BoardTask[]
  now: number
  actions: CloudBotSwarmBoardActions
}): React.JSX.Element {
  const t = useTranslate()
  const attempt = cloudBotAttemptLine(task, now, t)
  const sha = task.acceptedCommitSha ?? null
  const canOpen = Boolean(actions.openWorkspace && actions.canOpenWorkspace?.(task.taskKey))
  return (
    <li
      data-task-key={task.taskKey}
      className={cn(
        'flex min-w-0 flex-col gap-1 rounded-md border border-border bg-card px-2.5 py-2',
        task.state === 'blocked' && 'border-status-warning-text/40'
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span aria-hidden className="shrink-0">
          <StateIcon state={task.state} />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{task.title}</span>
        {task.kind === 'integration' ? (
          <Badge variant="tag" className="shrink-0">
            {t('cloudBots.board.kind.integration', 'Integration')}
          </Badge>
        ) : task.kind === 'readonly' ? (
          <Badge variant="tag" className="shrink-0">
            {t('cloudBots.board.kind.readonly', 'Read-only')}
          </Badge>
        ) : null}
      </span>
      <span className="text-xs text-muted-foreground">
        {cloudBotTaskStateLabel(task.state, t)}
        {sha ? (
          <>
            {' · '}
            <span className="font-mono">{shortSha(sha)}</span>
          </>
        ) : null}
        {attempt ? ` · ${attempt}` : null}
      </span>
      <LineageLine task={task} tasks={tasks} />
      {task.blockedReason ? (
        // Server-written words (RunBoard): shown as text, never markup.
        task.state === 'blocked' || task.state === 'failed' ? (
          <span className="flex items-start gap-1 text-xs text-status-warning-text">
            <CircleAlert aria-hidden className="mt-0.5 size-3 shrink-0" />
            <span className="min-w-0 break-words">{task.blockedReason}</span>
          </span>
        ) : (
          <span className="text-xs break-words text-muted-foreground">{task.blockedReason}</span>
        )
      ) : null}
      {(sha && actions.showFiles) || canOpen ? (
        <span className="flex flex-wrap gap-1.5 pt-0.5">
          {sha && actions.showFiles ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => actions.showFiles!(task.taskKey, sha)}
            >
              {t('cloudBots.task.files', 'Files')}
            </Button>
          ) : null}
          {canOpen ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => actions.openWorkspace!(task.taskKey)}
            >
              <FolderOpen aria-hidden />
              {t('cloudBots.takeover.open', 'Open workspace')}
            </Button>
          ) : null}
        </span>
      ) : null}
    </li>
  )
}

function PipelineStep({
  icon,
  label,
  muted
}: {
  icon: React.ReactNode
  label: string
  muted?: boolean
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'inline-flex min-w-0 items-center gap-1.5 text-xs',
        muted ? 'text-muted-foreground' : 'text-foreground'
      )}
    >
      <span aria-hidden className="shrink-0 [&_svg]:size-3.5">
        {icon}
      </span>
      <span className="min-w-0 break-words">{label}</span>
    </span>
  )
}

/** Integration, then the PR, then its merge: the run's one way out to GitHub. */
function Pipeline({ board }: { board: RunBoard }): React.JSX.Element | null {
  const t = useTranslate()
  const integration = board.integration
  const integrationTask = integration
    ? board.tasks.find((task) => task.taskKey === integration.taskKey)
    : undefined
  const publication = board.publication ?? null
  const pr = publication?.prNumber
    ? t('cloudBots.pub.prNumber', 'PR #{{number}}', { number: publication.prNumber })
    : t('cloudBots.pub.pr', 'Pull request')
  const merge = board.merge ? cloudBotMergeIntentCopy(board.merge, pr, t) : null
  if (!integration && !publication && !merge) {
    return null
  }
  const steps: React.JSX.Element[] = []
  if (integration) {
    steps.push(
      <PipelineStep
        key="integration"
        icon={<Layers />}
        label={t('cloudBots.board.integration', '{{task}}: {{state}}', {
          task: integrationTask?.title ?? t('cloudBots.board.integrationStep', 'Combine results'),
          state: cloudBotTaskStateLabel(integration.state, t)
        })}
        muted={integration.state === 'planned' || integration.state === 'ready'}
      />
    )
  }
  steps.push(
    publication ? (
      <PipelineStep
        key="pr"
        icon={<GitPullRequest />}
        label={cloudBotPublicationCopy({ ...publication, mergeIntents: undefined }, t)}
      />
    ) : (
      <PipelineStep
        key="pr"
        icon={<GitPullRequest />}
        label={t('cloudBots.board.prLater', 'PR after integration')}
        muted
      />
    )
  )
  if (merge) {
    steps.push(<PipelineStep key="merge" icon={<GitMerge />} label={merge} />)
  }
  return (
    <div
      role="group"
      aria-label={t('cloudBots.board.pipeline', 'Integration, PR and merge')}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border pt-2"
    >
      {steps.map((step, index) => (
        <React.Fragment key={step.key}>
          {index > 0 ? (
            <ArrowRight aria-hidden className="size-3 shrink-0 text-muted-foreground" />
          ) : null}
          {step}
        </React.Fragment>
      ))}
    </div>
  )
}

export function CloudBotSwarmBoard({
  board,
  now,
  actions = NO_ACTIONS,
  failure,
  onRetry
}: {
  board: RunBoard
  now: number
  actions?: CloudBotSwarmBoardActions
  /** The last refresh failed: the board shown is the last one that arrived. */
  failure?: CloudBotsFailure | null
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const steps = swarmSteps(board.tasks)
  const { maxConcurrentWorkers, active, queued } = board.caps
  return (
    <section className="space-y-2" aria-label={t('cloudBots.board.title', 'Progress')}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h4 className="text-xs font-medium text-muted-foreground">
          {t('cloudBots.board.title', 'Progress')}
        </h4>
        <span className="text-xs text-muted-foreground">
          {t('cloudBots.board.workers', '{{active}} of {{max}} workers busy', {
            active,
            max: maxConcurrentWorkers
          })}
          {queued > 0
            ? ` · ${t('cloudBots.board.queued', '{{count}} waiting for a worker', {
                count: queued
              })}`
            : null}
        </span>
      </div>
      {failure ? (
        <p
          role="status"
          className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
        >
          <span>
            {t('cloudBots.board.stale', 'Not updating: {{reason}}', {
              reason: cloudBotsFailureCopy(failure, t)
            })}
          </span>
          {onRetry ? (
            <Button type="button" variant="link" size="inlineText" onClick={onRetry}>
              {t('cloudBots.retry', 'Retry')}
            </Button>
          ) : null}
        </p>
      ) : null}
      {board.tasks.length === 0 ? (
        <p className="py-2 text-xs text-muted-foreground">
          {t('cloudBots.run.planning', 'The bot is planning the work.')}
        </p>
      ) : (
        <ol className="space-y-2">
          {steps.map((step, index) => (
            <li key={step[0]!.taskKey} className="space-y-1">
              {steps.length > 1 ? (
                <span className="block text-2xs text-muted-foreground">
                  {step.length > 1
                    ? t('cloudBots.board.stepParallel', 'Step {{n}} · {{count}} side by side', {
                        n: index + 1,
                        count: step.length
                      })
                    : t('cloudBots.board.step', 'Step {{n}}', { n: index + 1 })}
                </span>
              ) : null}
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {step.map((task) => (
                  <TaskCard
                    key={task.taskKey}
                    task={task}
                    tasks={board.tasks}
                    now={now}
                    actions={actions}
                  />
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      <Pipeline board={board} />
    </section>
  )
}
