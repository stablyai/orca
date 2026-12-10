/** Reuse shared agent-launch-mode; orchestration contributes only worker/--terminal vocabulary for its established receipts. */

import {
  decideAgentLaunchMode,
  downgradeAgentLaunchModeForHost,
  readAgentLaunchModeSettings,
  resolveAgentLaunchModeOnHost,
  type AgentLaunchModeSettings,
  type AgentLaunchSupportPlace,
  type AgentLaunchModeVocabulary
} from '../../../../../agent-launch/agent-launch-mode'

import type { AgentLaunchModeReceipt } from '../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { OrcaRuntimeService } from '../../../../orca-runtime'

type WorkerStartModeReceipt = AgentLaunchModeReceipt

/** Keep orchestration's exact worker/reused-terminal wording; receipts are read beside dispatch records. */
export const WORKER_START_VOCABULARY: AgentLaunchModeVocabulary = {
  structured: 'a structured chat session worker',
  terminal: 'a terminal agent worker',
  detailOverrides: {
    remote_execution_host: 'this worker runs on a remote execution host',
    reused_terminal: '--terminal reuses a running terminal agent'
  }
}

/** Keep worktree/model/effort visible as considered inputs even though they no longer force terminal mode. */
type WorkerStartModePlacement = {
  agent?: string
  on?: string
  terminal?: string
  worktree?: string
  model?: string
  effort?: string
}

export function decideWorkerStartMode(args: {
  params: WorkerStartModePlacement
  settings: AgentLaunchModeSettings | null | undefined
  /** The caller's lineage starts its workers as chats, whatever the settings say. */
  chatLineage?: boolean
  /** The start runs a named custom agent's own command, which only a terminal launch can carry. */
  terminalOnly?: boolean
}): WorkerStartModeReceipt {
  // A named custom agent's saved command only exists on a terminal launch: say so instead of
  // reporting the settings default, which would read as if a chat were merely not preferred.
  if (args.terminalOnly) {
    return {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'requested',
      detail: `Started ${WORKER_START_VOCABULARY.terminal}, the only mode that runs a named custom agent's own command.`
    }
  }
  return decideAgentLaunchMode({
    placement: args.params,
    settings: args.settings,
    chatLineage: args.chatLineage,
    vocabulary: WORKER_START_VOCABULARY
  })
}

export async function resolveWorkerStartModeOnHost(
  runtime: Pick<OrcaRuntimeService, 'getStructuredAgentSessionCreateSupport'>,
  mode: WorkerStartModeReceipt,
  place: AgentLaunchSupportPlace | undefined,
  agent: TuiAgent | undefined
): Promise<WorkerStartModeReceipt> {
  return resolveAgentLaunchModeOnHost(runtime, mode, place, agent, WORKER_START_VOCABULARY)
}

export function downgradeWorkerStartModeForHost(
  receipt: WorkerStartModeReceipt,
  support: { supported: boolean; reason?: 'agent' | 'remote' | 'wsl' } | null
): WorkerStartModeReceipt {
  return downgradeAgentLaunchModeForHost(receipt, support, WORKER_START_VOCABULARY)
}

export function readWorkerStartModeSettings(
  runtime: Parameters<typeof readAgentLaunchModeSettings>[0]
): AgentLaunchModeSettings | null {
  return readAgentLaunchModeSettings(runtime)
}
