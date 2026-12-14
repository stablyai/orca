import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { printOrchestrationResult } from '../agent-view'
import {
  getOptionalJsonFlag,
  getPresentNonBlankStringFlag,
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
    // Why: a blank selector would otherwise widen the list to every gate, or to the caller's own Run.
    const run = getPresentNonBlankStringFlag(flags, 'run')
    const task = getPresentNonBlankStringFlag(flags, 'task')
    const status = getPresentNonBlankStringFlag(flags, 'status')
    // Named runs can be inspected without resolving a pane identity.
    const from = run
      ? runScopedSessionCaller(flags)
      : await resolveCoordinatorTerminalHandle(flags, cwd, client)
    const result = await client.call<{
      gates: { id: string; task_id: string; question: string; options?: string; status: string }[]
      count: number
      runId?: string
    }>('orchestration.gateList', {
      task,
      status,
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
            options: gate.options && gate.options !== '[]' ? gate.options : undefined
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
        .map((gate) => `${gate.id} task=${gate.task_id} [${gate.status}] "${gate.question}"`)
        .join('\n')
    })
  }
}

function gateReceipt(gate: { id: string; task_id: string; status: string }) {
  return { gateId: gate.id, taskId: gate.task_id, status: gate.status }
}
