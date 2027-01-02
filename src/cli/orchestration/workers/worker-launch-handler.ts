import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { withReceiptNext } from '../receipt-next-text'
import {
  getPresentNonBlankRepeatedStringFlag,
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getPresentStringFlag
} from '../../arguments/flags'
import { RuntimeClientError, type RuntimeCallOptions } from '../../runtime/connection/types'
import type { RuntimeClient } from '../../runtime/client'
import {
  ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '#shared/orchestration/orchestration-runtime-capabilities'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { getOptionalPositiveIntegerValueFlag } from '../numeric-flags'
import { isDevCliInvocation } from '../recovery/runtime-compatibility'
import { resolveCoordinatorTerminalHandle } from '../identity/terminal-identity'
import { formatWorkerStart } from './worker-output'
import { isLiveWorkerStart, WORKER_START_VIEW } from './worker-start-agent-view'
import { reconcileWorkerStartTimeout } from './worker-start-timeout'
import {
  printOrchestrationResult,
  renderOrchestrationArgv,
  reportOrchestrationFailure
} from '../agent-view'
import { explainOlderRuntimeRunRequired } from '../recovery/older-runtime-run-binding'
import { withResolvedNextCommands } from '../recovery/orchestration-mutation-recovery'
import { readTextOrFileFlag, refuseWhitespaceOnlyText } from '../../arguments/command-body-input'
import { resolveRecipientReference } from '../../tab-reference/copied-tab-reference'
import { refuseAgentServerRoute } from '../identity/agent-server-route'
import { readWorkerStartWakeNote } from './worker-start-wake-note'

export const ORCHESTRATION_WORKER_LAUNCH_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-start': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    // Before any RPC; --spec-file may block on stdin, so it is read after the wake note.
    refuseWhitespaceOnlyText(flags, 'spec')
    // Read first, while the starting turn still runs, so a later turn this start wakes is told where
    // it came from.
    const wakeNote = await readWorkerStartWakeNote(client)
    await refuseAgentServerRoute('worker-start', ctx)
    const terminalFlag = getPresentStringFlag(flags, 'terminal')
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const requiredCommits = getPresentNonBlankRepeatedStringFlag(flags, 'require-commit')
    if (model || effort) {
      const status = await client.call('status.get')
      if (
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
    // An empty --item/--for must fail: a dropped link silently starts an unlinked worker.
    const item = getPresentNonBlankStringFlag(flags, 'item')
    const forQuestion = getPresentNonBlankStringFlag(flags, 'for')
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
      ...(requiredCommits.length ? { requiredCommits } : {}),
      baseBranch: getPresentNonBlankStringFlag(flags, 'base-branch'),
      displayName: getOptionalStringFlag(flags, 'display-name'),
      comment: getOptionalStringFlag(flags, 'comment'),
      setup: getOptionalStringFlag(flags, 'setup'),
      agent: getPresentNonBlankStringFlag(flags, 'agent'),
      model,
      effort,
      terminal,
      retryOf: getPresentNonBlankStringFlag(flags, 'retry-of'),
      timeoutMs: getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms'),
      run: getPresentNonBlankStringFlag(flags, 'run'),
      from: await resolveCoordinatorTerminalHandle(flags, client),
      devMode: isDevCliInvocation()
    }
    // Once a start was sent, the note prints however it ends: started, recovered or thrown.
    const result = await callOrchestrationMutation<RpcResultByMethod['orchestration.workerStart']>(
      client,
      flags,
      'orchestration.workerStart',
      params,
      requiredCommits.length ? checkedWorkerRecipient(params) : undefined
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
    const { result } = await client.call('orchestration.workerRetain', {
      dispatch
    })
    // A retained receipt without an owned terminal kept nothing open.
    return result.reason === 'no_owned_resource' ? result.reason : result.state
  } catch (error) {
    return error instanceof RuntimeClientError ? error.code : 'keep_open_failed'
  }
}

// A restart can replace the runtime between a standalone status probe and worker-start.
// Select the request on the connection that will actually carry the mutation.
function checkedWorkerRecipient(params: unknown): RuntimeCallOptions {
  return {
    requestSelection: {
      separateSocketRefusal:
        "--require-commit cannot be verified through a paired machine's WSL host. Run worker-start inside that WSL host, or start without --require-commit. No worker was started.",
      paramsForStatus(status) {
        if (
          typeof status === 'object' &&
          status !== null &&
          'capabilities' in status &&
          Array.isArray(status.capabilities) &&
          status.capabilities.includes(ORCHESTRATION_WORKER_REQUIRED_COMMITS_RUNTIME_CAPABILITY)
        ) {
          return params
        }
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update or restart Orca to use --require-commit.',
          { requestSent: false, effectsApplied: false }
        )
      }
    }
  }
}
