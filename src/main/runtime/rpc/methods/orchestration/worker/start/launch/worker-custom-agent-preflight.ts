import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  normalizeCustomTuiAgents,
  type CustomTuiAgent
} from '../../../../../../../../shared/agent-launch/catalog/custom-tui-agents'
import {
  describeCustomTuiAgents,
  findCustomTuiAgent
} from '../../../../../../../../shared/agent-launch/catalog/custom-tui-agent-selection'
import { isTuiAgentEnabled } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-selection'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'

/** What a named custom agent contributes to one worker start. */
export type WorkerCustomAgentSelection = {
  /** The saved entry's id; the start records it so the receipt names what was chosen. */
  id: string
  /** The saved entry's display name. */
  name: string
  /** The base agent the entry launches (its status, prompts and resume stay the base agent's). */
  agent: TuiAgent
  /** The entry's own command; it replaces the base agent's Settings command for this launch only. */
  command: string
}

/** The saved entries a host may name, read from that host's own Settings. */
export function readCustomTuiAgents(settings: {
  customTuiAgents?: CustomTuiAgent[]
}): CustomTuiAgent[] {
  return normalizeCustomTuiAgents(settings.customTuiAgents)
}

/**
 * Check that a `--custom-agent` selector names a usable saved entry, before anything is created.
 *
 * The command comes from the saved entry, never from the caller: naming an entry chooses among
 * commands the user already configured, so a worker start cannot introduce a command of its own.
 *
 * The agent-conflict check is deliberately NOT here: the caller may name an agent by an alias,
 * which is only resolved later. It runs in resolveWorkerCustomAgentSelection instead.
 */
export function assertWorkerCustomAgentSelectable(args: {
  customTuiAgents: readonly CustomTuiAgent[]
  selector: string
  disabledTuiAgents?: readonly string[]
  /** A terminal continues the agent already running there; it cannot be a different command. */
  terminal?: string
}): CustomTuiAgent {
  const { customTuiAgents, selector } = args
  if (args.terminal) {
    throw new OrchestrationError(
      'invalid_argument',
      '--custom-agent cannot combine with --terminal: a terminal continues the agent already running there. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const entry = findCustomTuiAgent(customTuiAgents, selector)
  if (!entry) {
    const available = describeCustomTuiAgents(customTuiAgents)
    throw new OrchestrationError(
      'agent_unconfigured',
      available
        ? `No custom agent named "${selector}" is configured. Configured custom agents: ${available}. No effects were applied.`
        : `No custom agent named "${selector}" is configured. Add one in Settings → Agents → Custom TUI agents first. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  if (args.disabledTuiAgents && !isTuiAgentEnabled(entry.agent, args.disabledTuiAgents)) {
    throw new OrchestrationError(
      'agent_unconfigured',
      `The custom agent ${entry.id} runs ${entry.agent}, which is disabled. Enable it before starting a worker with it. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return entry
}

/** Resolve `--custom-agent <id|name>` against the host's saved custom agents. */
export function resolveWorkerCustomAgent(
  runtime: {
    getClientSettings(): {
      customTuiAgents?: CustomTuiAgent[]
      disabledTuiAgents?: string[] | undefined
    }
  },
  params: { customAgent?: string | undefined; agent?: string | undefined; terminal?: string | undefined }
): WorkerCustomAgentSelection | undefined {
  if (!params.customAgent) {
    return undefined
  }
  const settings = runtime.getClientSettings()
  return resolveWorkerCustomAgentSelection({
    customTuiAgents: readCustomTuiAgents(settings),
    selector: params.customAgent,
    ...(params.agent ? { resolvedAgent: params.agent } : {}),
    ...(settings.disabledTuiAgents ? { disabledTuiAgents: settings.disabledTuiAgents } : {}),
    ...(params.terminal ? { terminal: params.terminal } : {})
  })
}

/**
 * Resolve `--custom-agent <id|name>` against the host's saved custom agents, including the check
 * that it agrees with the agent the start already resolved.
 */
export function resolveWorkerCustomAgentSelection(args: {
  customTuiAgents: readonly CustomTuiAgent[]
  selector: string
  /** The agent the start already resolved (an alias is resolved before this runs), if any. */
  resolvedAgent?: string
  disabledTuiAgents?: readonly string[]
  terminal?: string
}): WorkerCustomAgentSelection {
  const entry = assertWorkerCustomAgentSelectable({
    customTuiAgents: args.customTuiAgents,
    selector: args.selector,
    ...(args.disabledTuiAgents ? { disabledTuiAgents: args.disabledTuiAgents } : {}),
    ...(args.terminal ? { terminal: args.terminal } : {})
  })
  if (args.resolvedAgent && args.resolvedAgent !== entry.agent) {
    throw new OrchestrationError(
      'invalid_argument',
      `--agent ${args.resolvedAgent} and --custom-agent ${entry.id} name different agents. Use one. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return { id: entry.id, name: entry.name, agent: entry.agent, command: entry.command }
}
