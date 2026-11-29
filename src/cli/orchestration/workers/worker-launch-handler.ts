import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { withReceiptNext } from '../receipt-next-text'
import { getOptionalStringFlag, getPresentStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_TASK_WORKSPACE_ROUTING_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import type { TaskWorkspacePlan } from '../../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { isDevCliInvocation } from '../recovery/runtime-compatibility'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'
import { formatWorkerStart, type WorkerReleaseReceipt } from './worker-output'
import {
  isLiveWorkerStart,
  WORKER_START_VIEW,
  type WorkerStartAgentReceipt
} from './worker-start-agent-view'
import { reconcileWorkerStartTimeout } from './worker-start-timeout'
import {
  printOrchestrationResult,
  renderOrchestrationArgv,
  reportOrchestrationFailure
} from '../agent-view'
import { explainOlderRuntimeRunRequired } from '../recovery/older-runtime-run-binding'
import { withResolvedNextCommands } from '../recovery/orchestration-mutation-recovery'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import { refuseAgentServerRoute } from '../identity/agent-server-route'
import { readWorkerStartWakeNote } from './worker-start-wake-note'
import { formatTaskWorkspacePlan, readWorkerTaskWorkspace } from './worker-task-workspace'

export const ORCHESTRATION_WORKER_LAUNCH_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-start': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    const taskWorkspace = readWorkerTaskWorkspace(flags)
    if (flags.has('preview') && taskWorkspace) {
      const item = getOptionalStringFlag(flags, 'item')
      const result = await client.call<TaskWorkspacePlan>(
        'orchestration.workerTaskWorkspacePreview',
        {
          from: await resolveCoordinatorTerminalHandle(flags, cwd, client),
          origin: item ? `bot-item:${item}` : undefined,
          worktree: getOptionalStringFlag(flags, 'worktree'),
          repo: getOptionalStringFlag(flags, 'repo'),
          taskWorkspace
        }
      )
      printResult(result, json, formatTaskWorkspacePlan)
      return
    }
    // Read first, while the starting turn still runs, so a later turn this start wakes is told where
    // it came from.
    const wakeNote = await readWorkerStartWakeNote(client)
    await refuseAgentServerRoute('worker-start', ctx)
    const terminal = getPresentStringFlag(flags, 'terminal')
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    if (model || effort || taskWorkspace) {
      const status = await client.call<RuntimeStatus>('status.get')
      if (
        taskWorkspace &&
        !status.result.capabilities?.includes(ORCHESTRATION_TASK_WORKSPACE_ROUTING_CAPABILITY)
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update Orca to use task workspace routing.'
        )
      }
      if (
        (model || effort) &&
        !status.result.capabilities?.includes(
          ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
        )
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The connected Orca runtime does not support worker model or effort overrides. Update or restart Orca and try again.'
        )
      }
    }
    const task = getOptionalStringFlag(flags, 'task')
    const spec = await readTextOrFileFlag(flags, cwd, 'spec', false)
    const taskTitle = getOptionalStringFlag(flags, 'task-title')
    const deps = getOptionalStringFlag(flags, 'deps')
    const parent = getOptionalStringFlag(flags, 'parent')
    const item = getOptionalStringFlag(flags, 'item')
    const forQuestion = getOptionalStringFlag(flags, 'for')
    const params = {
      task,
      ...(spec ? { spec } : {}),
      ...(taskTitle ? { taskTitle } : {}),
      ...(deps ? { deps } : {}),
      ...(parent ? { parent } : {}),
      // The host checks the caller is a bot's own chat and the item is open, then records it.
      ...(item ? { origin: `bot-item:${item}` } : {}),
      ...(forQuestion ? { forQuestion } : {}),
      on: getOptionalStringFlag(flags, 'on'),
      worktree: getOptionalStringFlag(flags, 'worktree'),
      name: getOptionalStringFlag(flags, 'name'),
      repo: getOptionalStringFlag(flags, 'repo'),
      ...(taskWorkspace ? { taskWorkspace } : {}),
      baseBranch: getOptionalStringFlag(flags, 'base-branch'),
      displayName: getOptionalStringFlag(flags, 'display-name'),
      comment: getOptionalStringFlag(flags, 'comment'),
      setup: getOptionalStringFlag(flags, 'setup'),
      agent: getOptionalStringFlag(flags, 'agent'),
      model,
      effort,
      terminal,
      retryOf: getOptionalStringFlag(flags, 'retry-of'),
      timeoutMs: getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms'),
      run: getOptionalStringFlag(flags, 'run'),
      from: await resolveCoordinatorTerminalHandle(flags, cwd, client),
      devMode: isDevCliInvocation()
    }
    // Once a start was sent, the note prints however it ends: started, recovered or thrown.
    const result = await callOrchestrationMutation<WorkerStartAgentReceipt>(
      client,
      flags,
      'orchestration.workerStart',
      params
    )
      .catch(async (error: unknown) => {
        if (!flags.has('retry-request')) {
          const recovered = await reconcileWorkerStartTimeout(client, error)
          if (recovered) {
            return recovered
          }
        }
        throw await explainOlderRuntimeRunRequired(client, error)
      })
      .finally(() => {
        if (wakeNote) {
          process.stderr.write(`${wakeNote}\n`)
        }
      })
    const plan = result.result.taskWorkspacePlan
    if (plan?.action === 'continue') {
      const running = plan.state === 'ready' || plan.state === 'starting'
      const canFollowUp = plan.state === 'ready' || plan.state === 'succeeded'
      const keepOpenState =
        flags.has('keep-open') && running
          ? await keepWorkerOpen(client, plan.dispatchId)
          : undefined
      if (!running && !canFollowUp) {
        process.exitCode = 1
      }
      const recoveryCommand = canFollowUp
        ? undefined
        : renderOrchestrationArgv([
            'orchestration',
            'worker-show',
            '--dispatch',
            plan.dispatchId,
            '--json'
          ])
      printResult(
        {
          ...result,
          result: {
            ...result.result,
            ...(keepOpenState === 'retained' ? { keptOpen: true as const } : {}),
            ...(recoveryCommand ? { recoveryCommand } : {})
          }
        },
        json,
        () =>
          [
            formatTaskWorkspacePlan(plan),
            ...(keepOpenState === 'retained' ? ['Kept open after it finishes'] : []),
            recoveryCommand
              ? `Inspect this delivery with ${recoveryCommand}.`
              : 'Use orchestration send to give this worker further work.'
          ].join('\n')
      )
      reportExplicitKeepOpenFailure(flags.has('keep-open'), keepOpenState, plan.dispatchId)
      return
    }
    if (result.result.state !== 'ready') {
      process.exitCode = 1
    }
    const keepOpenState =
      (flags.has('keep-open') ||
        (result.result.keepOpenByDefault ?? startsInNewWorkspace(flags))) &&
      isLiveWorkerStart(result.result)
        ? await keepWorkerOpen(client, result.result.dispatchId)
        : undefined
    const renderedResult = {
      ...result,
      result: {
        ...withResolvedNextCommands(result.result),
        ...(keepOpenState === 'retained' ? { keptOpen: true as const } : {})
      }
    }
    if (flags.has('full')) {
      printResult(renderedResult, json, (value) =>
        withReceiptNext(
          `${formatWorkerStart(value)}${value.keptOpen ? '\nKept open after it finishes' : ''}`,
          value
        )
      )
    } else {
      printOrchestrationResult(renderedResult, json, WORKER_START_VIEW)
    }
    reportExplicitKeepOpenFailure(flags.has('keep-open'), keepOpenState, result.result.dispatchId)
  }
}

function reportExplicitKeepOpenFailure(
  explicit: boolean,
  state: string | undefined,
  dispatchId: string
): void {
  if (!explicit || !state || state === 'retained') {
    return
  }
  const verb =
    state === 'already_released'
      ? 'worker-read'
      : state.startsWith('release_') || state === 'no_owned_resource'
        ? 'worker-show'
        : 'worker-keep-open'
  reportOrchestrationFailure({
    code: 'not_kept_open',
    message: `${dispatchId} could not be kept open (${state}). Run ${renderOrchestrationArgv(['orchestration', verb, '--dispatch', dispatchId])}.`
  })
}

// Hosts that predate keepOpenByDefault keep every new-workspace worker open, its chat.
function startsInNewWorkspace(flags: Map<string, string | boolean>): boolean {
  const worktree = getOptionalStringFlag(flags, 'worktree')
  return worktree === 'new-child' || worktree === 'new-top-level'
}

// Every host version serves workerRetain, so older servers keep the worker open too.
export async function keepWorkerOpen(client: RuntimeClient, dispatch: string): Promise<string> {
  try {
    const { result } = await client.call<WorkerReleaseReceipt>('orchestration.workerRetain', {
      dispatch
    })
    // A retained receipt without an owned terminal kept nothing open.
    return result.reason === 'no_owned_resource' ? result.reason : result.state
  } catch (error) {
    return error instanceof RuntimeClientError ? error.code : 'keep_open_failed'
  }
}
