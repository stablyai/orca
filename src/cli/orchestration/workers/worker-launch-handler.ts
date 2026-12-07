import type { CommandHandler } from '../../dispatch/dispatch'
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
import { ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY } from '../../../shared/orchestration/orchestration-runtime-capabilities'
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
import {
  assertSingleStdinFileFlag,
  augmentWorkerStartErrorWithCreatedItem,
  buildCreatedBotItemReceipt,
  cancelCreatedBotItemAfterStartFailure,
  createBotItemForWorkerStart,
  isUncertainWorkerStartError,
  parseCreateItemWorkerStartFlags,
  refreshRetainedBotItemStatus
} from './worker-start-create-item'

export const ORCHESTRATION_WORKER_LAUNCH_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-start': async (ctx) => {
    const { flags, client, cwd, json } = ctx
    // Read first, while the starting turn still runs, so a later turn this start wakes is told where
    // it came from.
    const wakeNote = await readWorkerStartWakeNote(client)
    await refuseAgentServerRoute('worker-start', ctx)
    const terminalFlag = getPresentStringFlag(flags, 'terminal')
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    if (model || effort) {
      const status = await client.call<RuntimeStatus>('status.get')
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
    assertSingleStdinFileFlag(flags)
    const spec = await readTextOrFileFlag(flags, cwd, 'spec', false)
    const taskTitle = getOptionalStringFlag(flags, 'task-title')
    const deps = getPresentNonBlankStringFlag(flags, 'deps')
    // An empty --parent must fail: a dropped parent silently starts a root worker.
    const parent = getPresentStringFlag(flags, 'parent')
    // An empty --on/--worktree/--repo must fail: a dropped selector silently places the worker here.
    const on = getPresentStringFlag(flags, 'on')
    const worktree = getPresentStringFlag(flags, 'worktree')
    const name = getOptionalStringFlag(flags, 'name')
    const repo = getPresentStringFlag(flags, 'repo')
    const baseBranch = getPresentNonBlankStringFlag(flags, 'base-branch')
    const displayName = getOptionalStringFlag(flags, 'display-name')
    const comment = getOptionalStringFlag(flags, 'comment')
    const setup = getOptionalStringFlag(flags, 'setup')
    const agent = getOptionalStringFlag(flags, 'agent')
    const retryOf = getOptionalStringFlag(flags, 'retry-of')
    const timeoutMs = getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms')
    const run = getPresentNonBlankStringFlag(flags, 'run')
    const existingItem = getOptionalStringFlag(flags, 'item')
    const forQuestion = getOptionalStringFlag(flags, 'for')
    const createItemInput = await parseCreateItemWorkerStartFlags(flags, cwd, {
      task,
      spec,
      retryOf,
      on,
      setup
    })
    // With --on the terminal lives on that server, so this Orca's tabs cannot name it.
    const terminal = terminalFlag
      ? await resolveRecipientReference(client, terminalFlag, {
          remote: Boolean(on),
          flag: '--terminal'
        })
      : terminalFlag
    const from = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const createdItem = createItemInput
      ? await createBotItemForWorkerStart(client, createItemInput)
      : undefined
    const item = createdItem ? String(createdItem.number) : existingItem
    const params = {
      task,
      ...(spec ? { spec } : {}),
      ...(taskTitle ? { taskTitle } : {}),
      ...(deps ? { deps } : {}),
      ...(parent ? { parent } : {}),
      // The host checks the caller is a bot's own chat and the item is open, then records it.
      ...(item ? { origin: `bot-item:${item}` } : {}),
      ...(forQuestion ? { forQuestion } : {}),
      on,
      worktree,
      name,
      repo,
      baseBranch,
      displayName,
      comment,
      setup,
      agent,
      model,
      effort,
      terminal,
      retryOf,
      timeoutMs,
      run,
      from,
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
          try {
            const recovered = await reconcileWorkerStartTimeout(client, flags, error)
            if (recovered) {
              return recovered
            }
          } catch (reconciledError: unknown) {
            if (createdItem) {
              const status = await refreshRetainedBotItemStatus(client, createdItem)
              throw augmentWorkerStartErrorWithCreatedItem(reconciledError, createdItem, {
                retained: true,
                status
              })
            }
            throw reconciledError
          }
        }
        const explained = await explainOlderRuntimeRunRequired(client, error)
        if (createdItem) {
          if (isUncertainWorkerStartError(explained)) {
            const status = await refreshRetainedBotItemStatus(client, createdItem)
            throw augmentWorkerStartErrorWithCreatedItem(explained, createdItem, {
              retained: true,
              status
            })
          }
          const cleanup = await cancelCreatedBotItemAfterStartFailure(client, createdItem)
          throw augmentWorkerStartErrorWithCreatedItem(explained, createdItem, cleanup)
        }
        throw explained
      })
      .finally(() => {
        if (wakeNote) {
          process.stderr.write(`${wakeNote}\n`)
        }
      })
    const createdItemReceipt = createdItem
      ? result.result.state === 'failed'
        ? buildCreatedBotItemReceipt(createdItem, {
            outcome: await cancelCreatedBotItemAfterStartFailure(client, createdItem)
          })
        : isLiveWorkerStart(result.result)
          ? buildCreatedBotItemReceipt(createdItem, { linkedToStartedWorker: true })
          : buildCreatedBotItemReceipt(createdItem, {
              status: await refreshRetainedBotItemStatus(client, createdItem)
            })
      : undefined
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
        ...(keepOpenState === 'retained' ? { keptOpen: true as const } : {}),
        ...(createdItemReceipt ? { createdItem: createdItemReceipt } : {})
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
