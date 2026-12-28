import type { TerminalRecordsPart } from '../../../terminal/records/terminal-records-part'
import type { RuntimeHostPart } from '../../../construction/runtime-host-part'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import type { TerminalInputPart } from '../../../terminal/input/terminal-input-part'
import { selectLatestAgentStatusRow } from '../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import type { AgentWorkersPart } from '../agent-workers-part'
import { isEquivalentPaneKey } from '../../db/pane-key-match'

const TURN_END_WAIT_MS = 10_000

type HermesTurnRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalPaneKey'>
    host: Pick<RuntimeHostPart, 'subscribeAgentStatusRowChanges'>
    agents: Pick<PaneAgentsPart, 'readAgentStatusOfPanes'>
    input: Pick<TerminalInputPart, 'sendTerminal'>
    workers: Pick<AgentWorkersPart, 'workerStopInput'>
  }
}

export type HermesWorkerTurn = {
  /** Presses Ctrl+C in a running turn; true once it is reported over with no input queued behind it. */
  stop: () => Promise<boolean>
}

/** Runs a worker's stop, with its turn when Hermes runs it (null for an agent whose turn ends with its
 *  process), and types no mail into that Hermes until the stop settles. */
export async function withHermesWorkerTurn<T>(
  runtime: HermesTurnRuntime,
  terminal: { handle: string; agentIdentity?: TerminalAgent } | null,
  stopWorker: (turn: HermesWorkerTurn | null) => Promise<T>
): Promise<T> {
  if (terminal?.agentIdentity !== 'hermes') {
    return stopWorker(null)
  }
  const { handle } = terminal
  const resumeMail = runtime.parts.workers.workerStopInput.holdMail(handle)
  try {
    return await stopWorker({ stop: () => stopHermesTurn(runtime, handle) })
  } finally {
    resumeMail()
  }
}

/** Hermes runs turns in a gateway that outlives the pane and queues input sent during one. Its turn-end
 *  hook proves that one turn ended, not that the gateway is idle. */
async function stopHermesTurn(runtime: HermesTurnRuntime, handle: string): Promise<boolean> {
  const paneKey = runtime.parts.records.getTerminalPaneKey(handle)
  if (!paneKey) {
    return false
  }
  const readRow = () =>
    selectLatestAgentStatusRow({
      handles: new Set([handle]),
      paneKey,
      hookRows: runtime.parts.agents.readAgentStatusOfPanes([paneKey])
    })
  const row = readRow()
  // Read before Ctrl+C, which counts as input.
  const nothingQueued = runtime.parts.workers.workerStopInput.isEmptySince(
    handle,
    row?.turnStartedAt
  )
  // An `interrupted` row counts: after a user's Ctrl+C it holds back Hermes' own turn end.
  const ended = () => readRow()?.state === 'done'
  // At a prompt Ctrl+C only answers it.
  const turnEnded =
    row?.state === 'working' ? await interruptTurn(runtime, handle, paneKey, ended) : ended()
  return turnEnded && nothingQueued
}

async function interruptTurn(
  runtime: HermesTurnRuntime,
  handle: string,
  paneKey: string,
  ended: () => boolean
): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const settle = () => resolve(ended())
  const unsubscribe = runtime.parts.host.subscribeAgentStatusRowChanges((changed) => {
    if (isEquivalentPaneKey(changed, paneKey) && ended()) {
      resolve(true)
    }
  })
  const timer = setTimeout(settle, TURN_END_WAIT_MS)
  runtime.parts.input
    .sendTerminal(
      handle,
      { interrupt: true },
      { inputKind: 'orchestration', bypassPluginHooks: true }
    )
    .then((sent) => {
      if (!sent.accepted) {
        settle()
      }
    }, settle)
  try {
    return await promise
  } finally {
    clearTimeout(timer)
    unsubscribe()
  }
}
