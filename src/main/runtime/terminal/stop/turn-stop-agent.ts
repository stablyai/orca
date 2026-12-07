import { z } from 'zod'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { collectAgentTitleEvidence } from '../../../../shared/agent-status/title/agent-title-evidence'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { selectFreshExplicitAgentStatusRow } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'

const WorkerDispatchAgentOptionsSchema = lazyZodSchema(() =>
  z.object({
    agent: z.string().nullable().optional(),
    launch: z
      .object({
        effective: z.object({ agent: z.string().nullable().optional() }).optional()
      })
      .optional()
  })
)

function parseWorkerDispatchAgent(startOptions: string | null | undefined): TerminalAgent | null {
  if (!startOptions) {
    return null
  }
  try {
    const parsed = WorkerDispatchAgentOptionsSchema.safeParse(JSON.parse(startOptions))
    if (!parsed.success) {
      return null
    }
    const candidate = parsed.data.launch?.effective?.agent ?? parsed.data.agent
    return isTuiAgent(candidate) ? candidate : null
  } catch {
    return null
  }
}

/** Resolve the agent to press Stop for when an existing terminal has no launchAgent or cached foregroundAgent. */
export function resolveTurnStopAgent(args: {
  paneAgent: TerminalAgent | null
  handle: string
  paneKey: string
  hookRows: readonly AgentStatusIpcPayload[]
  turnStartedAt: number | null | undefined
  lastOscTitle: string | null | undefined
  lastAgentStatusObservedLive: boolean | undefined
  workerStartOptions: string | null | undefined
}): TerminalAgent | null {
  if (args.paneAgent) {
    return args.paneAgent
  }
  const hookRow = selectFreshExplicitAgentStatusRow({
    handles: [args.handle],
    paneKeys: [args.paneKey],
    hookRows: args.hookRows
  })
  if (
    isTuiAgent(hookRow?.agentType) &&
    (args.turnStartedAt == null || hookRow.receivedAt >= args.turnStartedAt)
  ) {
    return hookRow.agentType
  }
  if (args.lastAgentStatusObservedLive && args.lastOscTitle) {
    const titleAgent = collectAgentTitleEvidence(args.lastOscTitle).agent
    if (titleAgent) {
      return titleAgent
    }
  }
  return parseWorkerDispatchAgent(args.workerStartOptions)
}
