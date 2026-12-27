import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import {
  WORKER_WAIT_DEFAULT_MS,
  WORKER_WAIT_MAX_MS,
  type WorkerWaitResult
} from '#shared/orchestration/workers/orchestration-worker-wait'
import { workerSettings } from '../../../shared/orchestration/workers/worker-settings'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import {
  formatAgentFieldsText,
  formatFieldPairs,
  reportOrchestrationFailure,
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

  'orchestration worker-wait': async ({ flags, client, json }) => {
    const dispatch = getRequiredStringFlag(flags, 'dispatch')
    const timeoutMs =
      getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms') ?? WORKER_WAIT_DEFAULT_MS
    if (timeoutMs > WORKER_WAIT_MAX_MS) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--timeout-ms must be at most ${WORKER_WAIT_MAX_MS}. Wait again on the same Dispatch for longer work.`
      )
    }
    const response = await client
      .call<WorkerWaitResult>('orchestration.workerRead', {
        dispatch,
        source: 'result',
        timeoutMs
      })
      .catch((error: unknown) => {
        if (
          error instanceof RuntimeClientError &&
          (error.code === 'method_not_found' || error.code === 'invalid_argument')
        ) {
          throw new RuntimeClientError(
            error.code,
            `${error.message} If this host predates worker-wait, update it or use worker-show and worker-read.`
          )
        }
        throw error
      })
    if (!('outcome' in response.result)) {
      throw new RuntimeClientError(
        'unsupported_operation',
        'Update the worker host to use worker-wait.'
      )
    }
    const { error } = response.result
    const failure = error
      ? { ...error, message: escapeTerminalControlCharacters(error.message) }
      : undefined
    if (flags.has('full')) {
      printResult(response, json, formatAgentFieldsText)
      if (failure) {
        reportOrchestrationFailure(failure)
      }
      return
    }
    printOrchestrationResult(response, json, { fields: (result) => result, failure: () => failure })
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
