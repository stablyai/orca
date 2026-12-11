import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import {
  getOptionalJsonFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import {
  resolveCoordinatorTerminalHandle,
  runScopedSessionCaller
} from '../identity/terminal-identity'

export const ORCHESTRATION_GATE_HANDLERS: Record<string, CommandHandler> = {
  'orchestration gate-create': async ({ flags, client, cwd, json }) => {
    const result = await callOrchestrationMutation<{
      gate: { id: string; task_id: string; status: string }
    }>(client, flags, 'orchestration.gateCreate', {
      task: getRequiredStringFlag(flags, 'task'),
      question: getRequiredStringFlag(flags, 'question'),
      options: getOptionalJsonFlag(flags, 'options'),
      from: await resolveCoordinatorTerminalHandle(flags, cwd, client)
    })
    // The row echoes the question and options the caller just sent.
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, { fields: (value) => gateReceipt(value.gate) })
      return
    }
    printResult(
      result,
      json,
      (value) =>
        `Gate ${value.gate.id} created for task ${value.gate.task_id} [${value.gate.status}]`
    )
  },

  'orchestration gate-resolve': async ({ flags, client, cwd, json }) => {
    const result = await callOrchestrationMutation<{
      gate: { id: string; task_id: string; status: string; resolution: string }
    }>(client, flags, 'orchestration.gateResolve', {
      id: getRequiredStringFlag(flags, 'id'),
      resolution: getRequiredStringFlag(flags, 'resolution'),
      from: await resolveCoordinatorTerminalHandle(flags, cwd, client)
    })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, { fields: (value) => gateReceipt(value.gate) })
      return
    }
    printResult(result, json, (value) => `Gate ${value.gate.id} resolved: ${value.gate.resolution}`)
  },

  'orchestration gate-list': async ({ flags, client, cwd, json }) => {
    const run = getOptionalStringFlag(flags, 'run')
    // Named runs can be inspected without resolving a pane identity.
    const from = run
      ? runScopedSessionCaller(flags)
      : await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await client.call<{
      gates: {
        id: string
        task_id: string
        question: string
        options?: string
        status: string
        resolved_at?: string | null
        resolved_by?: unknown
      }[]
      count: number
      runId?: string
    }>('orchestration.gateList', {
      task: getOptionalStringFlag(flags, 'task'),
      status: getOptionalStringFlag(flags, 'status'),
      run,
      from
    })
    if (!flags.has('full')) {
      // Rows also carry resolutions and timestamps that no next command takes.
      printOrchestrationResult(result, json, {
        fields: (value) => ({
          gates: value.gates.map((gate) => ({
            id: gate.id,
            taskId: gate.task_id,
            status: gate.status,
            question: gate.question,
            options: gate.options && gate.options !== '[]' ? gate.options : undefined,
            resolvedBy: conciseResolver(gate.resolved_by),
            resolvedAt: gate.resolved_at || undefined
          })),
          runId: value.runId
        })
      })
      return
    }
    printResult(result, json, (value) => {
      if (value.gates.length === 0) {
        return 'No gates found.'
      }
      return value.gates
        .map(
          (gate) =>
            `${gate.id} task=${gate.task_id} [${gate.status}] "${gate.question}"${resolverSuffix(gate.resolved_by)}`
        )
        .join('\n')
    })
  }
}

function gateReceipt(gate: { id: string; task_id: string; status: string }) {
  return { gateId: gate.id, taskId: gate.task_id, status: gate.status }
}

function conciseResolver(value: unknown):
  | { kind: string; handle?: string; dispatchId?: string; runId?: string }
  | undefined {
  if (!isResolverFields(value)) {
    return undefined
  }
  return {
    kind: value.kind,
    handle: value.handle || undefined,
    dispatchId: value.dispatch_id || undefined,
    runId: value.run_id || undefined
  }
}

function resolverSuffix(value: unknown): string {
  if (!isResolverFields(value)) {
    return ''
  }
  const handle = value.handle ? ` handle=${value.handle}` : ''
  const dispatch = value.dispatch_id ? ` dispatch=${value.dispatch_id}` : ''
  return ` resolved_by=${value.kind}${handle}${dispatch}`
}

function isResolverFields(value: unknown): value is {
  kind: string
  handle: string | null
  dispatch_id: string | null
  run_id: string
} {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  if (!('kind' in value) || typeof value.kind !== 'string' || value.kind.length === 0) {
    return false
  }
  const handle = 'handle' in value ? value.handle : null
  const dispatchId = 'dispatch_id' in value ? value.dispatch_id : null
  const runId = 'run_id' in value ? value.run_id : null
  return (
    (handle === null || typeof handle === 'string') &&
    (dispatchId === null || typeof dispatchId === 'string') &&
    (runId === null || typeof runId === 'string')
  )
}
