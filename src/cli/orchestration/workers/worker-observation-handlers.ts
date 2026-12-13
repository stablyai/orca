import { workerSettings } from '../../../shared/orchestration/workers/worker-settings'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import {
  formatFieldPairs,
  printOrchestrationReceipt,
  printOrchestrationResult,
  renderOrchestrationArgv
} from '../agent-view'
import { modelWaitText, WORKER_SHOW_VIEW, workerProgressText } from './worker-agent-views'
import type { WorkerShowResult } from './worker-view-results'
import { getPresentStringFlag, getRequiredStringFlag } from '../../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type {
  OrchestrationWorkerReadResult,
  OrchestrationWorkerReadSource
} from '../../../shared/orchestration/workers/orchestration-worker-output'
import { formatWorkerRead, type LegacyWorkerReadResult } from './worker-output'
import { formatPlacementExplanation } from '../../../shared/orchestration/hosts/host-placement-explain'

export const ORCHESTRATION_WORKER_OBSERVATION_HANDLERS: Record<string, CommandHandler> = {
  'orchestration worker-show': async ({ flags, client, json }) => {
    const result = await client.call<WorkerShowResult>('orchestration.workerShow', {
      dispatch: getRequiredStringFlag(flags, 'dispatch')
    })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, WORKER_SHOW_VIEW)
      return
    }
    printResult(result, json, (value) => {
      const lines = [
        `${value.dispatch?.id ?? 'unknown'} task=${value.dispatch?.taskId ?? 'unknown'} [${value.worker.state}] stage=${value.worker.stage}`
      ]
      const settings = workerSettings(value.worker.startOptions)
      if (settings) {
        lines.push(formatFieldPairs({ settings }))
      }
      if (value.dispatch?.followUpOf) {
        lines.push(`Follow-up of: dispatch:${value.dispatch.followUpOf}`)
      }
      const progress = workerProgressText(value)
      if (progress) {
        lines.push(`Progress: ${progress}`)
      }
      // This Orca's record of a worker on a server that did not answer.
      if (value.server) {
        lines.push(
          `Server: ${value.server.name} (record as of ${value.server.asOf})`,
          ...(value.observation?.reason ? [`Note: ${value.observation.reason}`] : []),
          ...(value.lastReport ? [`Last report: ${value.lastReport}`] : [])
        )
      }
      if (value.placement) {
        lines.push(...formatPlacementExplanation(value.placement))
      }
      if (value.attachedTo) {
        lines.push(
          `Attached to: dispatch:${value.attachedTo.parentDispatchId} as ${value.attachedTo.role}${value.attachedTo.keep ? ' (kept)' : ''}${value.attachedTo.snapshotCommit ? ` on snapshot ${value.attachedTo.snapshotCommit.slice(0, 12)}` : ''}`
        )
      }
      for (const a of value.attachments ?? []) {
        lines.push(`Attached: dispatch:${a.dispatchId} ${a.role}${a.keep ? ' (kept)' : ''}`)
      }
      // A live PTY can contain a dead agent; show the independent agent verdict and recovery action.
      if (value.projection) {
        lines.push(
          `Agent liveness: ${value.projection.liveness.verdict}`,
          `Next action: ${renderOrchestrationArgv(value.projection.nextAction.argv) ?? 'none'}`
        )
        const stalled = modelWaitText(value.projection)
        if (stalled) {
          lines.push(`Model wait: ${stalled}`)
        }
        // `input` is a question the worker asked that awaits an answer, as worker-list shows.
        if (value.projection.attention) {
          lines.push(`Attention: ${value.projection.attention.categories.join(',') || 'none'}`)
        }
      }
      // Older runtimes omit agentWait; absence is unknown, distinct from an evaluated null.
      if (value.observation === undefined || !('agentWait' in value.observation)) {
        lines.push('Interactive wait: unknown (not evaluated)')
      } else if (value.observation.agentWait) {
        const wait = value.observation.agentWait
        lines.push(
          `Waiting on a human: ${wait.reason ?? 'interactive prompt'} (via ${wait.source})`
        )
      } else {
        lines.push('Interactive wait: none')
      }
      if (value.autoReleaseAt) {
        lines.push(`Auto-release: ${value.autoReleaseAt}`)
      }
      return lines.join('\n')
    })
  },

  'orchestration worker-read': async ({ flags, client, json }) => {
    const cursorFlag = getPresentStringFlag(flags, 'cursor')
    const cursor =
      cursorFlag !== undefined && /^\d+$/.test(cursorFlag)
        ? Number.parseInt(cursorFlag, 10)
        : cursorFlag
    const source = getPresentStringFlag(flags, 'source')
    if (source !== undefined && !['auto', 'transcript', 'terminal'].includes(source)) {
      throw new RuntimeClientError(
        'invalid_argument',
        '--source must be auto, transcript, or terminal'
      )
    }
    const result = await client.call<OrchestrationWorkerReadResult | LegacyWorkerReadResult>(
      'orchestration.workerRead',
      {
        dispatch: getRequiredStringFlag(flags, 'dispatch'),
        cursor,
        limit: getOptionalPositiveIntegerValueFlag(flags, 'limit'),
        source: source as OrchestrationWorkerReadSource | undefined
      }
    )
    printOrchestrationReceipt(result, { flags, json }, formatWorkerRead)
  }
}
