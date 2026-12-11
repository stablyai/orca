// A run, live: re-read every few seconds until it settles (every 30 s while it waits on a person,
// never while hidden), with its Needs-you items, read-only files and changes, and takeover.
import { splitRunBlockers } from './cloud-bot-run-copy'
import React, { useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import type {
  RunDetail,
  TaskView,
  WorkspaceView
} from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import type { NeedsYouItem } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'
import { cloudBotsCall, cloudBotsFailureCopy, newCloudBotsRequestId } from './cloud-bots-call'
import { CloudBotRunView } from './CloudBotRunView'
import { CloudBotInspectPanel } from './CloudBotInspectPanel'
import { CloudBotNeedsYouList } from './CloudBotNeedsYouList'
import { CloudBotRunSwarmBoard } from './CloudBotSwarmBoardContainer'
import { CloudBotReviewDiff } from './CloudBotReviewDiff'
import { CloudBotTakeoverDialog } from './CloudBotTakeoverDialog'
import { CloudBotHandbackDialog } from './CloudBotHandbackDialog'
import { isTerminalPhase } from './cloud-bot-run-actions'
import { continueCloudBotWorkInOwnWorkspace } from './cloud-bot-continue'
import { openCloudBotWorkspace } from './cloud-bot-workspace-open'
import { useCloudBotRunActions } from './use-cloud-bot-run-actions'
import { useCloudBotNeedsYou } from './use-cloud-bot-needs-you'
import { useCloudBotsQuery } from './use-cloud-bots-query'
import { cloudBotLoginProvider } from './cloud-bot-login-provider'

const LIVE_POLL_MS = 3_000
/** A run waiting on a person can wait for days; acting on it from here reloads at once. */
const HUMAN_WAIT_POLL_MS = 30_000
const HUMAN_WAIT_PHASES = new Set<string>(['needs_you', 'waiting_review'])

function runPollMs(phase: RunDetail['phase']): number | undefined {
  if (isTerminalPhase(phase)) {
    return undefined
  }
  return HUMAN_WAIT_PHASES.has(phase) ? HUMAN_WAIT_POLL_MS : LIVE_POLL_MS
}

type Inspecting = { task: TaskView; sha: string; path: string; kind: 'tree' | 'blob' }

export function CloudBotRunContainer({
  runId,
  meUserId,
  needsYou,
  onBack,
  onNeedsYouChanged
}: {
  runId: string
  meUserId: string | null
  needsYou: readonly NeedsYouItem[]
  onBack?: () => void
  onNeedsYouChanged: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const run = useCloudBotsQuery('getRun', { runId }, (value) => runPollMs(value.phase), {
    pauseWhileHidden: true
  })
  const [inspecting, setInspecting] = useState<Inspecting | null>(null)
  const [diffTask, setDiffTask] = useState<TaskView | null>(null)
  const [takingOver, setTakingOver] = useState<TaskView | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [handingBack, setHandingBack] = useState<WorkspaceView | null>(null)
  const reload = (): void => {
    run.reload()
    onNeedsYouChanged()
  }
  const needs = useCloudBotNeedsYou(reload)
  const tree = useCloudBotsQuery(
    'inspectTree',
    inspecting && inspecting.kind === 'tree'
      ? { runId, taskKey: inspecting.task.taskKey, sha: inspecting.sha, path: inspecting.path }
      : null
  )
  const blob = useCloudBotsQuery(
    'inspectBlob',
    inspecting && inspecting.kind === 'blob'
      ? { runId, taskKey: inspecting.task.taskKey, sha: inspecting.sha, path: inspecting.path }
      : null
  )
  const diff = useCloudBotsQuery(
    'reviewDiff',
    diffTask ? { runId, taskKey: diffTask.taskKey } : null
  )
  const detail = run.state === 'ready' ? run.value : null
  const actions = useCloudBotRunActions(runId, {
    reload,
    inspect: (task, sha) => setInspecting({ task, sha, path: '', kind: 'tree' }),
    reviewDiff: setDiffTask,
    confirmTakeover: setTakingOver,
    openWorkspace: (workspace) => {
      if (!detail) {
        return
      }
      const task = detail.tasks.find((entry) => entry.taskKey === workspace.taskKey)
      setOpening(workspace.taskKey)
      void openCloudBotWorkspace(
        runId,
        workspace,
        `${detail.botName ?? 'Cloud bot'} · ${task?.title ?? workspace.taskKey}`
      ).finally(() => setOpening(null))
    },
    continueInOwnWorkspace: (workspace) =>
      detail ? continueCloudBotWorkInOwnWorkspace(detail.repoFullName, workspace) : undefined
  })
  if (run.state === 'loading') {
    return (
      <div className="space-y-3">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-20 w-full" />
      </div>
    )
  }
  if (run.state === 'error') {
    return (
      <InlineError
        title={t('cloudBots.run.loadFailed', 'Couldn’t load this run.')}
        detail={cloudBotsFailureCopy(run.failure, t)}
        retryLabel={t('cloudBots.retry', 'Retry')}
        onRetry={run.reload}
      />
    )
  }
  if (inspecting) {
    return (
      <CloudBotInspectPanel
        sha={inspecting.sha}
        path={inspecting.path}
        tree={inspecting.kind === 'tree' ? tree : null}
        blob={inspecting.kind === 'blob' ? blob : null}
        onOpen={(path, kind) => setInspecting({ ...inspecting, path, kind })}
        onBack={() => setInspecting(null)}
      />
    )
  }
  // A blocked run's blockers show under "Blocked"; the rest stay in the list below.
  const { blockers, rest: mine } = splitRunBlockers(run.value, needsYou)
  const holder =
    run.value.payer?.kind === 'agent_login' && run.value.payer.holderUserId !== meUserId
      ? run.value.payer.holderName
      : undefined
  // Hand back asks first; Open workspace shows busy while it pairs.
  const viewActions = {
    ...actions,
    handback: setHandingBack,
    pending: opening ? new Set([...(actions.pending ?? []), `open:${opening}`]) : actions.pending
  }
  return (
    <>
      <CloudBotRunView
        run={run.value}
        meUserId={meUserId}
        actions={viewActions}
        onBack={onBack}
        blockers={blockers}
      >
        {mine.length ? (
          <section className="rounded-lg border border-border px-3 py-1">
            <CloudBotNeedsYouList
              items={mine}
              handlers={{ ...needs.handlers, openRun: undefined }}
            />
          </section>
        ) : null}
        <CloudBotRunSwarmBoard run={run.value} meUserId={meUserId} actions={actions} />
      </CloudBotRunView>
      {needs.dialog}
      {handingBack ? (
        <CloudBotHandbackDialog
          open
          onOpenChange={(open) => (open ? undefined : setHandingBack(null))}
          taskTitle={
            run.value.tasks.find((task) => task.taskKey === handingBack.taskKey)?.title ??
            handingBack.taskKey
          }
          workRef={handingBack.workRef}
          onConfirm={() => actions.handback?.(handingBack)}
        />
      ) : null}
      {takingOver ? (
        <CloudBotTakeoverDialog
          open
          onOpenChange={(open) => (open ? undefined : setTakingOver(null))}
          taskTitle={takingOver.title}
          holderName={holder}
          provider={cloudBotLoginProvider(run.value.payer?.agent)}
          onConfirm={() => {
            void cloudBotsCall('takeover', {
              runId,
              taskKey: takingOver.taskKey,
              body: { v: 1, requestId: newCloudBotsRequestId() }
            }).then((result) => {
              if (!result.ok) {
                toast.error(cloudBotsFailureCopy(result.error, t))
              }
              run.reload()
            })
          }}
        />
      ) : null}
      {diffTask ? (
        <Dialog open onOpenChange={(open) => (open ? undefined : setDiffTask(null))}>
          <DialogContent scrollable className="max-h-[calc(100dvh-2rem)] sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{diffTask.title}</DialogTitle>
            </DialogHeader>
            {diff.state === 'ready' ? (
              <CloudBotReviewDiff diff={diff.value} />
            ) : diff.state === 'error' ? (
              <InlineError
                title={t('cloudBots.approval.diffFailed', 'Couldn’t load the changes.')}
                detail={cloudBotsFailureCopy(diff.failure, t)}
                retryLabel={t('cloudBots.retry', 'Retry')}
                onRetry={diff.reload}
              />
            ) : (
              <Skeleton className="h-24 w-full" />
            )}
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  )
}
