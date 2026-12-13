// A run's tasks: each one's state, its accepted commit, its pull request and the actions the
// caller holds for it (retry, inspect, review, publish, take over).
import React from 'react'
import { CircleCheck, CircleDashed, CircleX, ExternalLink, GitPullRequest } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import type { RunDetail, TaskView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { cloudBotPublicationCopy, cloudBotTaskStateLabel } from './cloud-bot-run-copy'
import { CloudBotMergeIntent } from './CloudBotMergeIntent'
import { CloudBotFollowUp } from './CloudBotFollowUp'
import { cloudBotWorkspaceLine } from './cloud-bot-run-workspace-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import {
  canFollowUpTask,
  isTerminalPhase,
  runCapabilities,
  shortSha,
  taskPublication,
  taskRepoPublications,
  taskWorkspace,
  type CloudBotRunActions
} from './cloud-bot-run-actions'

function TaskIcon({ state }: { state: TaskView['state'] }): React.JSX.Element {
  if (state === 'succeeded' || state === 'no_code') {
    return <CircleCheck className="size-3.5 text-status-success" />
  }
  if (state === 'failed' || state === 'blocked') {
    return <CircleX className="size-3.5 text-destructive" />
  }
  return <CircleDashed className="size-3.5 text-muted-foreground" />
}

function TaskRow({
  run,
  task,
  actions,
  now
}: {
  run: RunDetail
  task: TaskView
  actions: CloudBotRunActions
  now: number
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const can = runCapabilities(run)
  const pending = actions.pending ?? new Set<string>()
  const workspace = taskWorkspace(run, task.taskKey)
  const publication = taskPublication(run, task.taskKey)
  const repoPublications = taskRepoPublications(run, task.taskKey)
  const head = task.acceptedCommitSha ?? workspace?.workHeadSha ?? null
  const workspaceLine = workspace ? cloudBotWorkspaceLine(workspace, t, locale) : null
  const live = !isTerminalPhase(run.phase)
  const canRetry =
    can.operate && live && (task.state === 'failed' || task.state === 'blocked') && actions.retry
  const followUp = canFollowUpTask(run, task) ? actions.followUp : undefined
  const canTakeover =
    can.operate &&
    live &&
    workspace?.writer.holder === 'bot' &&
    workspace.takeoverState === 'none' &&
    actions.takeover
  const canPublish =
    task.state === 'succeeded' &&
    task.kind !== 'readonly' &&
    // Auto mode opens the PR itself: Open PR is for a run that ended without one (pr=off, a stop)
    // and for a publication whose outcome is unknown.
    ((!publication && !live && repoPublications.length === 0) ||
      publication?.state === 'uncertain' ||
      publication?.state === 'fenced') &&
    (can.operate || can.approve) &&
    actions.publish
  const intent = publication?.mergeIntents?.[0]
  const prOpen =
    publication?.state === 'created' ||
    publication?.state === 'updated' ||
    publication?.state === 'existing'
  return (
    <li className="space-y-1.5 py-2.5">
      <div className="flex items-start gap-2.5">
        <span aria-hidden className="mt-0.5 shrink-0">
          <TaskIcon state={task.state} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{task.title}</span>
          <span className="block text-xs text-muted-foreground">
            {cloudBotTaskStateLabel(task.state, t)}
            {head ? (
              <>
                {' · '}
                <span className="font-mono">{shortSha(head)}</span>
              </>
            ) : null}
            {task.result?.tests
              ? ` · ${
                  task.result.tests.passed
                    ? t('cloudBots.task.testsPassed', 'Checks passed')
                    : t('cloudBots.task.testsFailed', 'Checks failed')
                }`
              : null}
          </span>
          {workspaceLine ? (
            <span className="mt-1 block text-xs text-muted-foreground">{workspaceLine}</span>
          ) : null}
          {task.result?.summary ? (
            <span className="mt-1 block text-xs text-foreground/80">{task.result.summary}</span>
          ) : null}
        </span>
      </div>
      {[...(publication ? [publication] : []), ...repoPublications].map((entry) => (
        <div key={entry.prKey} className="flex items-center gap-2 pl-6 text-xs">
          <GitPullRequest aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            {/* A multi-repo task has one PR per changed repo: each names its repo. */}
            {repoPublications.length > 0 && entry.repoFullName ? (
              <span className="font-mono">{entry.repoFullName} · </span>
            ) : null}
            {cloudBotPublicationCopy(entry, t)}
          </span>
          {entry.prUrl ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => openAppHttpLink(entry.prUrl!, { destination: 'system' })}
            >
              <ExternalLink aria-hidden />
              {t('cloudBots.pub.open', 'GitHub')}
            </Button>
          ) : null}
        </div>
      ))}
      {publication ? (
        <CloudBotMergeIntent
          intent={intent ?? null}
          canAsk={can.merge && prOpen && Boolean(actions.merge)}
          canCancel={can.operate && Boolean(actions.cancelMerge)}
          pending={pending.has(`merge:${task.taskKey}`)}
          onMerge={(when) => actions.merge?.(task, when)}
          onReverify={() => actions.reverifyMerge?.(task)}
          onCancel={() => actions.cancelMerge?.(task)}
          now={now}
        />
      ) : null}
      <div className={cn('flex flex-wrap gap-1.5 pl-6', 'empty:hidden')}>
        {can.inspect && head && actions.inspect ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => actions.inspect!(task, head)}
          >
            {t('cloudBots.task.files', 'Files')}
          </Button>
        ) : null}
        {can.inspect && head && task.kind !== 'readonly' && actions.reviewDiff ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => actions.reviewDiff!(task)}
          >
            {t('cloudBots.task.changes', 'Changes')}
          </Button>
        ) : null}
        {canPublish ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending.has(`publish:${task.taskKey}`)}
            onClick={() => actions.publish!(task)}
          >
            {publication?.state === 'uncertain'
              ? t('cloudBots.pub.checkAgain', 'Check again')
              : t('cloudBots.pub.publishNow', 'Open PR')}
          </Button>
        ) : null}
        {canRetry ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending.has(`retry:${task.taskKey}`)}
            onClick={() => actions.retry!(task)}
          >
            {t('cloudBots.task.retry', 'Retry')}
          </Button>
        ) : null}
        {followUp ? (
          <CloudBotFollowUp
            pending={pending.has(`followUp:${task.taskKey}`)}
            onSend={(instructions) => followUp(task, instructions)}
          />
        ) : null}
        {canTakeover ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending.has(`takeover:${task.taskKey}`)}
            onClick={() => actions.takeover!(task)}
          >
            {t('cloudBots.task.takeover', 'Take over')}
          </Button>
        ) : null}
      </div>
    </li>
  )
}

export function CloudBotRunTasks({
  run,
  actions,
  now: pinnedNow
}: {
  run: RunDetail
  actions: CloudBotRunActions
  /** Fixtures pin the clock. */
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  const clock = useNow(60_000, pinnedNow === undefined)
  const now = pinnedNow ?? clock
  if (run.tasks.length === 0) {
    return (
      <p className="py-2 text-xs text-muted-foreground">
        {isTerminalPhase(run.phase)
          ? t('cloudBots.run.noTasks', 'This run made no tasks.')
          : t('cloudBots.run.planning', 'The bot is planning the work.')}
      </p>
    )
  }
  return (
    <ul className="divide-y divide-border">
      {run.tasks.map((task) => (
        <TaskRow key={task.taskKey} run={run} task={task} actions={actions} now={now} />
      ))}
    </ul>
  )
}
