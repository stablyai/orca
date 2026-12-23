/** `--terminal` with `--model`/`--effort`: moves a chat worker's own session to them, so it keeps its history. */

import { computeAgentSessionPayloadFingerprint } from '../../../../../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { checkAgentLaunchModelPreferences } from '../../../../../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { isStructuredWorkerHandle } from '../../../../../../../../shared/orchestration/workers/structured-worker-handle'
import type { OrchestrationPartyIdentity as OrchestrationParty } from '../../../../../../../../shared/orchestration/mailbox/orchestration-party-identity'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { mintAgentSessionOperationId } from '../../../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import {
  requireRunningStructuredWorker,
  resolveStructuredWorkerIdentity
} from '../../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { OrchestrationWorkerLaunchSelection } from './worker-launch-preferences'

const NO_EFFECTS = 'No effects were applied.'

export type WorkerSessionModelChange = {
  /** Call once this start holds the worker; returns what its next turn runs on. */
  apply: () => Promise<OrchestrationWorkerLaunchSelection>
}

export async function prepareWorkerSessionModelChange(args: {
  runtime: Pick<OrcaRuntimeService, 'ensureStructuredAgentSessionHost'>
  db: OrchestrationDb
  terminal: OrchestrationParty
  model?: string
  effort?: string
}): Promise<WorkerSessionModelChange | undefined> {
  const { runtime, db, terminal, model, effort } = args
  if (!model && !effort) {
    return undefined
  }
  if (!model) {
    throw refusal('invalid_argument', '--effort requires --model.')
  }
  const handle = terminal.terminalHandle
  if (!handle || !isStructuredWorkerHandle(handle)) {
    throw refusal(
      'capability_unsupported',
      `--model and --effort can change only a worker Orca runs in Chat mode; ${terminal.address} is not one. Omit them to continue it as it is, or start a new worker without --terminal.`
    )
  }
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  const identity = resolveStructuredWorkerIdentity(handle, db)
  if (!host || !identity) {
    throw refusal('capability_unsupported', `Orca cannot reach the chat of worker ${handle}.`)
  }
  const { sessionId } = requireRunningStructuredWorker(identity)

  const readIdle = async () => {
    // Reading options opens the conversation, so the work read below sees it.
    const options = await host.readOptions(sessionId)
    const work = await host.currentWork(sessionId)
    // Open background work also blocks: the host defers the restart a new model needs until it ends.
    if (
      host.childWorkOpen(sessionId) ||
      (work && (work.working() || work.owesAnySend() || work.hasActionablePrompt()))
    ) {
      throw refusal(
        'worker_busy',
        `Worker ${terminal.address} is busy with a turn or background task, and its model and effort change only when it is idle. Wait, then start again.`
      )
    }
    return options
  }

  const { models } = await readIdle()
  const record = host.deps.store.getRecord(sessionId)
  const agent = record && isTuiAgent(record.provider) ? record.provider : null
  if (!agent) {
    throw refusal('capability_unsupported', `Orca cannot change the model of worker ${handle}.`)
  }
  const listed = models.find((row) => row.id === model)
  if (!listed) {
    const checked = checkAgentLaunchModelPreferences({ agent, surface: 'chat', model, effort })
    if ('refusal' in checked) {
      throw refusal(checked.refusal.code, checked.refusal.message)
    }
  } else if (
    effort &&
    listed.effortsKnown !== false &&
    ![...listed.efforts, ...(listed.chatEfforts ?? [])].some((choice) => choice.value === effort)
  ) {
    throw refusal('invalid_argument', `Model ${model} does not support effort ${effort}.`)
  }

  const pick = async (key: 'model' | 'effort', value: string): Promise<void> => {
    const fields = { key, value }
    const result = await host.setOption(
      { callerKey: `orchestration:${handle}` },
      {
        envelope: {
          sessionId,
          clientOperationId: mintAgentSessionOperationId(Date.now()),
          expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? null,
          payloadFingerprint: computeAgentSessionPayloadFingerprint({
            method: 'agentSession.setOption',
            sessionId,
            fields
          })
        },
        ...fields
      }
    )
    if (!result.ok) {
      throw new OrchestrationError(
        'worker_model_change_failed',
        `The worker's chat refused ${key} ${value}: ${result.refusal.message}`
      )
    }
  }

  return {
    apply: async () => {
      await readIdle()
      await pick('model', model)
      if (effort) {
        await pick('effort', effort)
      }
      const { current } = await host.readOptions(sessionId)
      if (current.model !== model || (effort && current.effort !== effort)) {
        throw new OrchestrationError(
          'worker_model_change_failed',
          `The worker's chat now reads model ${current.model ?? 'unknown'}, effort ${current.effort ?? 'unknown'}, not what was asked. The task was not sent.`
        )
      }
      return { agent, model: current.model, effort: current.effort ?? null }
    }
  }
}

function refusal(code: string, message: string): OrchestrationError {
  return new OrchestrationError(code, `${message} ${NO_EFFECTS}`, { effectsApplied: false })
}
