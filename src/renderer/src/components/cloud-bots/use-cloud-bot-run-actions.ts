// The run view's actions as C1 calls: each keeps its own requestId across a retry of the same
// click, disables its button while in flight, and re-reads the run when it lands.
import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type {
  RendererCloudBotsOp,
  CloudBotsResult,
  CloudBotsParams,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall, cloudBotsFailureCopy, newCloudBotsRequestId } from './cloud-bots-call'
import type { CloudBotRunActions } from './cloud-bot-run-actions'

export type CloudBotRunActionsDeps = {
  reload: () => void
  inspect: CloudBotRunActions['inspect']
  reviewDiff: CloudBotRunActions['reviewDiff']
  confirmTakeover: CloudBotRunActions['takeover']
  openWorkspace: CloudBotRunActions['openWorkspace']
  continueInOwnWorkspace: CloudBotRunActions['continueInOwnWorkspace']
}

export function useCloudBotActionRunner(reload: () => void): {
  pending: ReadonlySet<string>
  run: <K extends RendererCloudBotsOp>(
    key: string,
    op: K,
    params: (requestId: string) => CloudBotsParams<K>,
    options?: { quiet?: boolean }
  ) => Promise<CloudBotsResult<CloudBotsValue<K>>>
} {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  // A key's id survives a failed attempt, so pressing again retries the same request.
  const ids = useRef(new Map<string, string>())
  const run = useCallback(
    async <K extends RendererCloudBotsOp>(
      key: string,
      op: K,
      params: (requestId: string) => CloudBotsParams<K>,
      options?: { quiet?: boolean }
    ): Promise<CloudBotsResult<CloudBotsValue<K>>> => {
      const requestId = ids.current.get(key) ?? newCloudBotsRequestId()
      ids.current.set(key, requestId)
      setPending((previous) => new Set(previous).add(key))
      const result = await cloudBotsCall(op, params(requestId))
      setPending((previous) => {
        const next = new Set(previous)
        next.delete(key)
        return next
      })
      if (result.ok || !result.error.retryable) {
        ids.current.delete(key)
      }
      reload()
      if (!result.ok && !options?.quiet) {
        toast.error(cloudBotsFailureCopy(result.error, translate))
      }
      return result
    },
    [reload]
  )
  return { pending, run }
}

export function useCloudBotRunActions(
  runId: string,
  deps: CloudBotRunActionsDeps
): CloudBotRunActions {
  const runner = useCloudBotActionRunner(deps.reload)
  const v = 1 as const
  return {
    pending: runner.pending,
    stop: () =>
      void runner.run('stop', 'stopRun', (requestId) => ({ runId, body: { v, requestId } })),
    retry: (task) =>
      void runner.run(`retry:${task.taskKey}`, 'retryTask', (requestId) => ({
        runId,
        taskKey: task.taskKey,
        body: { v, requestId, seenAttemptNo: task.currentAttemptNo }
      })),
    followUp: async (task, instructions) => {
      const result = await runner.run(`followUp:${task.taskKey}`, 'retryTask', (requestId) => ({
        runId,
        taskKey: task.taskKey,
        body: { v, requestId, seenAttemptNo: task.currentAttemptNo, instructions }
      }))
      return result.ok
    },
    publish: (task) =>
      void runner.run(`publish:${task.taskKey}`, 'publishTask', (requestId) => ({
        runId,
        taskKey: task.taskKey,
        body: { v, requestId }
      })),
    merge: (task, when) =>
      void runner.run(`merge:${task.taskKey}`, 'mergeTask', (requestId) => ({
        runId,
        taskKey: task.taskKey,
        body: { v, requestId, when }
      })),
    reverifyMerge: (task) =>
      void runner.run(`merge:${task.taskKey}`, 'reverifyMerge', (requestId) => ({
        runId,
        taskKey: task.taskKey,
        body: { v, requestId }
      })),
    cancelMerge: (task) =>
      void runner.run(`merge:${task.taskKey}`, 'cancelMerge', (requestId) => ({
        runId,
        taskKey: task.taskKey,
        body: { v, requestId }
      })),
    handback: (workspace) =>
      void runner.run(`handback:${workspace.taskKey}`, 'handback', (requestId) => ({
        runId,
        taskKey: workspace.taskKey,
        body: { v, requestId, expectedWriterGeneration: workspace.writer.generation }
      })),
    takeover: deps.confirmTakeover,
    inspect: deps.inspect,
    reviewDiff: deps.reviewDiff,
    openWorkspace: deps.openWorkspace,
    continueInOwnWorkspace: deps.continueInOwnWorkspace
  }
}
