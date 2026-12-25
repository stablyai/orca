import { readLaunchSpeed } from '../launch-speed'
import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import {
  TASK_LIST_VIEW,
  TASK_RECEIPT_VIEW,
  type TaskListResult,
  type TaskReceiptResult
} from './task-agent-views'
import {
  getOptionalStringFlag,
  getPresentNonBlankStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { RuntimeClientError } from '../../runtime/connection/types'
import {
  ORCHESTRATION_LAUNCH_SPEED_RUNTIME_CAPABILITY,
  ORCHESTRATION_TASK_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY,
  ORCHESTRATION_TASK_UPDATE_NOTE_RUNTIME_CAPABILITY
} from '../../../shared/orchestration/orchestration-runtime-capabilities'
import { abbreviateOrchestrationTasks } from '../../../shared/orchestration/orchestration-task-summary'
import { escapeTerminalControlCharacters } from '../../../shared/terminal/output/terminal-control-character-escape'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { readInjectedAgentSessionId } from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { readCallerPaneKey } from '../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import { readTextOrFileFlag } from '../../arguments/command-body-input'
import {
  resolveCoordinatorTerminalHandle,
  runScopedSessionCaller
} from '../identity/terminal-identity'

const TASK_STATUS_VALUES = [
  'pending',
  'ready',
  'dispatched',
  'completed',
  'failed',
  'blocked'
] as const

const TASK_STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUS_VALUES)

function isTaskStatusValue(value: string): value is (typeof TASK_STATUS_VALUES)[number] {
  return TASK_STATUS_SET.has(value)
}

export const ORCHESTRATION_TASK_HANDLERS: Record<string, CommandHandler> = {
  'orchestration task-create': async ({ flags, client, cwd, json }) => {
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const speed = readLaunchSpeed(flags)
    // Validate flags before the caller lookup so a bad flag fails without any RPC.
    const params = {
      spec: await readTextOrFileFlag(flags, cwd, 'spec', true),
      taskTitle: getOptionalStringFlag(flags, 'task-title'),
      displayName: getOptionalStringFlag(flags, 'display-name'),
      model,
      effort,
      speed,
      deps: getPresentNonBlankStringFlag(flags, 'deps'),
      // An empty --parent must fail: a dropped parent silently creates a root task.
      parent: getPresentNonBlankStringFlag(flags, 'parent'),
      run: getPresentNonBlankStringFlag(flags, 'run')
    }
    if (model || effort || speed) {
      const status = await client.call<RuntimeStatus>('status.get')
      if (
        speed &&
        !status.result.capabilities?.includes(ORCHESTRATION_LAUNCH_SPEED_RUNTIME_CAPABILITY)
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'Update or restart Orca to use --speed.'
        )
      }
      if (
        !status.result.capabilities?.includes(
          ORCHESTRATION_TASK_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
        )
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The connected Orca runtime does not support task model or effort defaults. Update or restart Orca and try again.'
        )
      }
    }
    const callerTerminalHandle = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await callOrchestrationMutation<TaskReceiptResult>(
      client,
      flags,
      'orchestration.taskCreate',
      { ...params, callerTerminalHandle }
    )
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, TASK_RECEIPT_VIEW)
      return
    }
    printResult(result, json, (r) => `Created ${r.task.id} [${r.task.status}]`)
  },

  'orchestration task-list': async ({ flags, client, cwd, json }) => {
    const brief = flags.has('brief')
    const run = getPresentNonBlankStringFlag(flags, 'run')
    const status = getPresentNonBlankStringFlag(flags, 'status')
    const callerTerminalHandle = run
      ? runScopedSessionCaller(flags)
      : await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await client.call<TaskListResult>('orchestration.taskList', {
      status,
      ready: flags.has('ready') ? true : undefined,
      brief: brief ? true : undefined,
      run,
      callerTerminalHandle
    })
    // Only hosts that omit spec_truncated need client-side abbreviation.
    const needsClientAbbreviation =
      brief && result.result.tasks.some((task) => task.spec_truncated === undefined)
    const output = needsClientAbbreviation
      ? {
          ...result,
          result: { ...result.result, tasks: abbreviateOrchestrationTasks(result.result.tasks) }
        }
      : result
    if (!flags.has('full')) {
      printOrchestrationResult(output, json, TASK_LIST_VIEW)
      return
    }
    printResult(output, json, (r) => {
      if (r.count === 0) {
        return r.legacyReadOnly ? 'No legacy tasks (read-only).' : 'No tasks.'
      }
      const tasks = r.tasks
        .map((task) => {
          const label = task.display_name ?? task.task_title ?? task.spec
          const head = `${task.id} [${task.status}] ${sliceAtCodeUnitLimit(label, 60)}`
          const assignment =
            task.status === 'dispatched' && task.assignee_handle
              ? ` -> ${task.assignee_handle} (${task.dispatch_id ?? '?'})`
              : ''
          const lines = [`${head}${assignment}`, `  Spec: ${task.spec.replace(/\r?\n/g, '\n    ')}`]
          if (task.result != null) {
            lines.push(`  Result: ${task.result.replace(/\r?\n/g, '\n    ')}`)
          }
          return escapeTerminalControlCharacters(lines.join('\n'))
        })
        .join('\n')
      return r.legacyReadOnly ? `Legacy Run ${r.runId} (read-only)\n${tasks}` : tasks
    })
  },

  'orchestration task-update': async ({ flags, client, cwd, json }) => {
    const hasStatus = flags.has('status')
    const hasNote = flags.has('note') || flags.has('note-file')
    if (hasStatus === hasNote) {
      throw new RuntimeClientError(
        'invalid_argument',
        hasStatus
          ? '--note is for passive worker updates and cannot be combined with --status.'
          : 'Choose --status or --note (or --note-file).'
      )
    }
    if (hasNote && flags.has('result')) {
      throw new RuntimeClientError('invalid_argument', '--result requires --status.')
    }
    let status: (typeof TASK_STATUS_VALUES)[number] | undefined
    if (hasStatus) {
      const requested = getRequiredStringFlag(flags, 'status')
      if (!isTaskStatusValue(requested)) {
        throw new RuntimeClientError(
          'invalid_argument',
          `invalid status '${requested}', expected one of: ${TASK_STATUS_VALUES.join(', ')}`
        )
      }
      status = requested
    }
    const id = hasStatus
      ? getRequiredStringFlag(flags, 'id')
      : getPresentNonBlankStringFlag(flags, 'id')
    const run = getPresentNonBlankStringFlag(flags, 'run')
    if (hasNote) {
      const runtimeStatus = await client.call<RuntimeStatus>('status.get')
      if (
        !runtimeStatus.result.capabilities?.includes(
          ORCHESTRATION_TASK_UPDATE_NOTE_RUNTIME_CAPABILITY
        )
      ) {
        throw new RuntimeClientError(
          'unsupported_capability',
          "This Orca doesn't support task-update --note yet."
        )
      }
    }
    const note = hasNote ? await readTextOrFileFlag(flags, cwd, 'note', true) : undefined
    const callerTerminalHandle = await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const senderPaneKey =
      !hasNote || callerTerminalHandle === undefined || readInjectedAgentSessionId()
        ? undefined
        : readCallerPaneKey(process.env)
    const dispatchCapability = getOptionalStringFlag(flags, 'dispatch-capability')
    const result = await callOrchestrationMutation<TaskReceiptResult>(
      client,
      flags,
      'orchestration.taskUpdate',
      {
        id,
        status,
        result: getOptionalStringFlag(flags, 'result'),
        note,
        run,
        callerTerminalHandle,
        ...(senderPaneKey ? { senderPaneKey } : {})
      },
      dispatchCapability ? { orchestrationCapability: dispatchCapability } : undefined
    )
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, TASK_RECEIPT_VIEW)
      return
    }
    printResult(result, json, (r) =>
      r.progressNote !== undefined
        ? `Recorded note on ${r.task.id}: ${r.progressNote}`
        : `Updated ${r.task.id} -> ${r.task.status}`
    )
  }
}
