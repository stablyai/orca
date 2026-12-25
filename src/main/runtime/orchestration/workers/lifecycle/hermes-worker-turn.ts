import type { OrcaRuntimeService } from '../../../orca-runtime'
import { selectLatestAgentStatusRow } from '../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalAgent } from '../../../../../shared/agent-status/identity/terminal-agent'
import { isEquivalentPaneKey } from '../../db/pane-key-match'

const TURN_END_WAIT_MS = 10_000

export type HermesTurnRuntime = Pick<
  OrcaRuntimeService,
  | 'getTerminalPaneKey'
  | 'readAgentStatusOfPanes'
  | 'sendTerminal'
  | 'subscribeAgentStatusRowChanges'
>

export type HermesWorkerTurn = {
  ended: () => boolean
  /** Presses the agent's Ctrl+C; true once its turn-end hook reports the turn over. */
  interrupt: () => Promise<boolean>
}

/** Hermes runs turns in a gateway that outlives the pane, so only its turn-end hook proves one ended.
 *  Null for every other agent, whose turn ends with its process. */
export function hermesWorkerTurn(
  runtime: HermesTurnRuntime,
  terminal: { handle: string; agentIdentity?: TerminalAgent } | null
): HermesWorkerTurn | null {
  if (terminal?.agentIdentity !== 'hermes') {
    return null
  }
  const { handle } = terminal
  const paneKey = runtime.getTerminalPaneKey(handle)
  const readRow = () =>
    paneKey
      ? selectLatestAgentStatusRow({
          handles: new Set([handle]),
          paneKey,
          hookRows: runtime.readAgentStatusOfPanes([paneKey])
        })
      : null
  const ended = () => {
    const row = readRow()
    // Orca infers `interrupted` from the key press alone, before Hermes confirms anything.
    return row?.state === 'done' && row.interrupted !== true
  }
  return {
    ended,
    interrupt: async () => {
      // At a prompt Ctrl+C only answers it.
      if (!paneKey || readRow()?.state !== 'working') {
        return ended()
      }
      const { promise, resolve } = Promise.withResolvers<boolean>()
      const settle = () => resolve(ended())
      const unsubscribe = runtime.subscribeAgentStatusRowChanges((changed) => {
        if (isEquivalentPaneKey(changed, paneKey) && ended()) {
          resolve(true)
        }
      })
      const timer = setTimeout(settle, TURN_END_WAIT_MS)
      runtime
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
  }
}
