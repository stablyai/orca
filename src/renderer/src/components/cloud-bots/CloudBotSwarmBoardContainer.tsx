// The live swarm board for a run with more than one task, with its loading and error states.
import React from 'react'
import { InlineError } from '@/components/ui/inline-error'
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import { useNow } from '@/lib/window-activity/use-now'
import { cloudBotsFailureCopy } from './cloud-bots-call'
import { CloudBotSwarmBoard, type CloudBotSwarmBoardActions } from './CloudBotSwarmBoard'
import { isSwarmBoard } from './cloud-bot-swarm-layout'
import { useCloudBotRunBoard } from './use-cloud-bot-run-board'
import type { RunDetail } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import { runCapabilities, taskWorkspace, type CloudBotRunActions } from './cloud-bot-run-actions'

export function CloudBotSwarmBoardContainer({
  runId,
  actions,
  now: pinnedNow
}: {
  runId: string
  actions?: CloudBotSwarmBoardActions
  /** Fixtures pin the clock. */
  now?: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const board = useCloudBotRunBoard(runId)
  const clock = useNow(60_000, pinnedNow === undefined)
  const now = pinnedNow ?? clock
  if (board.state === 'loading') {
    return (
      <div className="space-y-2" aria-busy>
        <Skeleton className="h-3 w-24" />
        <div className="grid gap-1.5 sm:grid-cols-2">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </div>
    )
  }
  if (board.state === 'unavailable') {
    return (
      <p className="text-xs text-muted-foreground">
        {t('cloudBots.board.unavailable', 'This run’s progress isn’t available to you.')}
      </p>
    )
  }
  if (board.state === 'error') {
    return (
      <InlineError
        title={t('cloudBots.board.loadFailed', 'Couldn’t load the run’s progress.')}
        detail={cloudBotsFailureCopy(board.failure, t)}
        retryLabel={t('cloudBots.retry', 'Retry')}
        onRetry={board.retry}
      />
    )
  }
  if (!isSwarmBoard(board.board)) {
    return null
  }
  return (
    <CloudBotSwarmBoard
      board={board.board}
      now={now}
      actions={actions}
      failure={board.failure}
      onRetry={board.retry}
    />
  )
}

/** The board inside a run view, for a run that split into tasks; wired to the run view's actions. */
export function CloudBotRunSwarmBoard({
  run,
  meUserId,
  actions
}: {
  run: RunDetail
  meUserId: string | null
  actions: CloudBotRunActions
}): React.JSX.Element | null {
  if (!isSwarmBoard(run)) {
    return null
  }
  const can = runCapabilities(run)
  const taskOf = (taskKey: string) => run.tasks.find((task) => task.taskKey === taskKey)
  return (
    <CloudBotSwarmBoardContainer
      runId={run.runId}
      actions={{
        showFiles:
          can.inspect && actions.inspect
            ? (taskKey, sha) => {
                const task = taskOf(taskKey)
                if (task) {
                  actions.inspect!(task, sha)
                }
              }
            : undefined,
        openWorkspace: actions.openWorkspace
          ? (taskKey) => {
              const workspace = taskWorkspace(run, taskKey)
              if (workspace) {
                actions.openWorkspace!(workspace)
              }
            }
          : undefined,
        // Only a taker's own workspace opens, as in the takeover banner.
        canOpenWorkspace: (taskKey) => {
          const workspace = taskWorkspace(run, taskKey)
          return (
            workspace?.takeoverState === 'active' &&
            meUserId !== null &&
            workspace.writer.userId === meUserId
          )
        }
      }}
    />
  )
}
