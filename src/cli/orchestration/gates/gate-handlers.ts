import type { CommandHandler } from '../../dispatch/dispatch'
import { printResult } from '../../output/command-result-output'
import { formatFieldPairs, printOrchestrationResult } from '../agent-view'
import {
  getOptionalJsonFlag,
  getOptionalStringFlag,
  getRequiredNonBlankStringFlag,
  getRequiredStringFlag
} from '../../arguments/flags'
import { callOrchestrationMutation } from '../recovery/mutation-request'
import {
  resolveCoordinatorTerminalHandle,
  runScopedSessionCaller
} from '../identity/terminal-identity'
import { escapeTerminalControlCharacters } from '#shared/terminal/output/terminal-control-character-escape'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const ORCHESTRATION_GATE_HANDLERS: Record<string, CommandHandler> = {
  'orchestration gate-create': async ({ flags, client, json }) => {
    const result = await callOrchestrationMutation(client, flags, 'orchestration.gateCreate', {
      task: getRequiredStringFlag(flags, 'task'),
      question: getRequiredNonBlankStringFlag(flags, 'question'),
      options: getOptionalJsonFlag(flags, 'options'),
      from: await resolveCoordinatorTerminalHandle(flags, client)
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

  'orchestration gate-resolve': async ({ flags, client, json }) => {
    const result = await callOrchestrationMutation(client, flags, 'orchestration.gateResolve', {
      id: getRequiredStringFlag(flags, 'id'),
      resolution: getRequiredNonBlankStringFlag(flags, 'resolution'),
      from: await resolveCoordinatorTerminalHandle(flags, client)
    })
    if (!flags.has('full')) {
      printOrchestrationResult(result, json, { fields: (value) => gateReceipt(value.gate) })
      return
    }
    printResult(result, json, (value) => `Gate ${value.gate.id} resolved: ${value.gate.resolution}`)
  },

  'orchestration gate-list': async ({ flags, client, json }) => {
    const run = getOptionalStringFlag(flags, 'run')
    // Named runs can be inspected without resolving a pane identity.
    const from = run
      ? runScopedSessionCaller(flags)
      : await resolveCoordinatorTerminalHandle(flags, client)
    const result = await client.call<RpcResultByMethod['orchestration.gateList']>(
      'orchestration.gateList',
      {
        task: getOptionalStringFlag(flags, 'task'),
        status: getOptionalStringFlag(flags, 'status'),
        run,
        from
      }
    )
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
        .map((gate) => {
          const question = escapeTerminalControlCharacters(JSON.stringify(gate.question))
          const row = `${gate.id} task=${gate.task_id} [${gate.status}] ${question}`
          return gate.status === 'resolved' && gate.resolution?.trim()
            ? `${row} ${formatFieldPairs({ resolution: gate.resolution })}`
            : row
        })
        .join('\n')
    })
  }
}

function gateReceipt(gate: { id: string; task_id: string; status: string }) {
  return { gateId: gate.id, taskId: gate.task_id, status: gate.status }
}
