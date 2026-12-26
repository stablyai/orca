import type { CommandHandler, HandlerContext } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { withReceiptNext } from '../receipt-next-text'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag
} from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  ORCHESTRATION_WORKER_COPILOT_CONTEXT_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import { parseExtraAgentArgs } from '#shared/agent-launch/startup/automation-extra-agent-args'
import { findOptionOccurrence } from '#shared/cli/command-option-occurrence'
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
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import { refuseAgentServerRoute } from '../identity/agent-server-route'
import { readWorkerStartWakeNote } from './worker-start-wake-note'

/** Only public launch choices cross the wire. Parser diagnostics can contain rejected values. */
function workerLaunchFlags({ flags, rawArgs }: HandlerContext) {
  const model = getOptionalStringFlag(flags, 'model')
  const effort = getOptionalStringFlag(flags, 'effort')
  const extraAgentArgs = getPresentStringFlag(flags, 'extra-agent-args')
  if (!extraAgentArgs) {
    return { model, effort }
  }
  if (
    rawArgs &&
    rawArgs.filter((arg) => arg === '--extra-agent-args' || arg.startsWith('--extra-agent-args='))
      .length > 1
  ) {
    throw new RuntimeClientError('invalid_argument', 'Pass --extra-agent-args only once.')
  }
  if (flags.get('agent') !== 'copilot' || flags.has('terminal')) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--extra-agent-args requires --agent copilot without --terminal.'
    )
  }
  const parsed = parseExtraAgentArgs({ agent: 'copilot', extraAgentArgs })
  if (!parsed.ok || !parsed.tokens.length) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Copilot worker arguments accept only --model, --reasoning-effort and --context default|long_context.'
    )
  }
  const extraModel = findOptionOccurrence(parsed.tokens, ['--model'], true)?.value
  const extraEffort = findOptionOccurrence(parsed.tokens, ['--reasoning-effort'], true)?.value
  const context = findOptionOccurrence(parsed.tokens, ['--context'], true)?.value
  if (extraModel && !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/.test(extraModel)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use a public Copilot model ID in --extra-agent-args.'
    )
  }
  if (
    (extraModel && flags.has('model')) ||
    (extraEffort && flags.has('effort')) ||
    parsed.tokens.filter((token) => token === '--context' || token.startsWith('--context='))
      .length > 1
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Set each worker model, effort or context only once.'
    )
  }
  return {
    model: model ?? extraModel,
    effort: effort ?? extraEffort,
    copilotContext: context
  }
}

export const ORCHESTRATION_WORKER_LAUNCH_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-start': async (ctx) => {
    const { model, effort, copilotContext } = workerLaunchFlags(ctx)
    const { flags, client, cwd, json } = ctx
    // Read first, while the starting turn still runs, so a later turn this start wakes is told where
    // it came from.
    const wakeNote = await readWorkerStartWakeNote(client)
    await refuseAgentServerRoute('worker-start', ctx)
    const terminalFlag = getPresentStringFlag(flags, 'terminal')
    if (model || effort || copilotContext) {
      const status = await client.call<RuntimeStatus>('status.get')
      if (
        copilotContext &&
        !status.result.capabilities?.includes(
          ORCHESTRATION_WORKER_COPILOT_CONTEXT_RUNTIME_CAPABILITY
        )
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update or restart Orca to use Copilot worker context overrides.'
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
    const task = getPresentNonBlankStringFlag(flags, 'task')
    const spec = await readTextOrFileFlag(flags, cwd, 'spec', false)
    const taskTitle = getOptionalStringFlag(flags, 'task-title')
    const deps = getPresentNonBlankStringFlag(flags, 'deps')
    // An empty --parent must fail: a dropped parent silently starts a root worker.
    const parent = getPresentStringFlag(flags, 'parent')
    const item = getOptionalStringFlag(flags, 'item')
    const forQuestion = getOptionalStringFlag(flags, 'for')
    const on = getPresentStringFlag(flags, 'on')
    // With --on the terminal lives on that server, so this Orca's tabs cannot name it.
    const terminal = terminalFlag
      ? await resolveRecipientReference(client, terminalFlag, {
          remote: Boolean(on),
          flag: '--terminal'
        })
      : terminalFlag
    const params = {
      task,
      ...(spec ? { spec } : {}),
      ...(taskTitle ? { taskTitle } : {}),
      ...(deps ? { deps } : {}),
      ...(parent ? { parent } : {}),
      // The host checks the caller is a bot's own chat and the item is open, then records it.
      ...(item ? { origin: `bot-item:${item}` } : {}),
      ...(forQuestion ? { forQuestion } : {}),
      // An empty --on/--worktree/--repo must fail: a dropped selector silently places the worker here.
      on,
      worktree: getPresentStringFlag(flags, 'worktree'),
      name: getOptionalStringFlag(flags, 'name'),
      repo: getPresentStringFlag(flags, 'repo'),
      baseBranch: getPresentNonBlankStringFlag(flags, 'base-branch'),
      displayName: getOptionalStringFlag(flags, 'display-name'),
      comment: getOptionalStringFlag(flags, 'comment'),
      setup: getOptionalStringFlag(flags, 'setup'),
      agent: getOptionalStringFlag(flags, 'agent'),
      model,
      effort,
      ...(copilotContext ? { copilotContext } : {}),
      terminal,
      retryOf: getPresentNonBlankStringFlag(flags, 'retry-of'),
      timeoutMs: getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms'),
      run: getPresentNonBlankStringFlag(flags, 'run'),
      from: await resolveCoordinatorTerminalHandle(flags, client),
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
          const recovered = await reconcileWorkerStartTimeout(client, flags, error)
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
    // Only an explicit --keep-open fails the start; a new workspace's default is best effort.
    if (flags.has('keep-open') && keepOpenState && keepOpenState !== 'retained') {
      const dispatchId = result.result.dispatchId
      // The worker runs either way, so the next step never starts it again.
      const verb =
        keepOpenState === 'already_released'
          ? 'worker-read'
          : keepOpenState.startsWith('release_') || keepOpenState === 'no_owned_resource'
            ? 'worker-show'
            : 'worker-keep-open'
      reportOrchestrationFailure({
        code: 'not_kept_open',
        message: `${dispatchId} started but was not kept open (${keepOpenState}). Run ${renderOrchestrationArgv(['orchestration', verb, '--dispatch', dispatchId])}.`
      })
    }
  }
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
