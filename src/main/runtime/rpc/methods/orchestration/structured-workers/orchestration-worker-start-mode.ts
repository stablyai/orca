/** Reuse shared agent-launch-mode; orchestration contributes only worker/--terminal vocabulary for its established receipts. */

import {
  decideAgentLaunchMode,
  downgradeAgentLaunchModeForHost,
  resolveAgentLaunchModeOnHost,
  type AgentLaunchModeSettings,
  type AgentLaunchSupportPlace,
  type AgentLaunchModeVocabulary
} from '../../../../../agent-launch/agent-launch-mode'
import { readAgentLaunchModeSettings } from '../../../../../agent-launch/agent-launch-mode-settings'

import type { AgentLaunchModeReceipt } from '../../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentLaunchSurface } from '../../../../../../shared/agent-launch/contracts/agent-launch-surface'
import { nativeChatPreferenceFor } from '../../../../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  AGENT_COPY_OPTION_ID,
  agentCopyBase
} from '../../../../../../shared/agent-launch/catalog/agent-copies'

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
  /** `--surface`: the caller's pick for this start, over the settings and the lineage. */
  surface?: AgentLaunchSurface
}

export function decideWorkerStartMode(args: {
  params: WorkerStartModePlacement
  settings: AgentLaunchModeSettings | null | undefined
  /** The caller's lineage starts its workers as chats, unless the start or its agent copy picks
   *  the CLI. */
  chatLineage?: boolean
}): WorkerStartModeReceipt {
  // `--agent <copy id>` is decided as its base agent, under the copy's own settings.
  const base = args.params.agent ? agentCopyBase(args.params.agent) : null
  const { surface, ...placement } = args.params
  // A copy set to CLI is made to run in a terminal (Claude Code's Code Mode runs nowhere else), so
  // it keeps its CLI in a chat lineage too; built-in agents still start as the lineage's chats.
  if (!surface && base && args.chatLineage && !nativeChatPreferenceFor(args.settings, base)) {
    return {
      mode: 'terminal',
      preferred: 'terminal',
      reason: 'user_default',
      detail: `Started ${WORKER_START_VOCABULARY.terminal}: agent copy ${args.params.agent} is set to CLI in your settings.`
    }
  }
  return decideAgentLaunchMode({
    placement: base ? { ...placement, agent: base } : placement,
    settings: args.settings,
    chatLineage: args.chatLineage,
    ...(surface ? { surface } : {}),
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
  runtime: Parameters<typeof readAgentLaunchModeSettings>[0],
  agent?: string
): AgentLaunchModeSettings | null {
  return readAgentLaunchModeSettings(
    runtime,
    agent && agentCopyBase(agent)
      ? { sessionOptions: { [AGENT_COPY_OPTION_ID]: agent } }
      : undefined
  )
}
