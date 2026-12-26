import {
  AGENT_STATUS_TOOL_INPUT_MAX_LENGTH,
  normalizeOptionalField
} from '../../../../agent-status/contracts/agent-status-field-normalization'
import { usableAgentChildLabel } from '../../../../agent-status/presentation/agent-child-row-name'
import { toSafeDisplayLine } from '../../../../text/display-text-safety'
import type { ClaudeLaunchedBackgroundTasks } from '../background-tasks/claude-owed-task-notifications'

/** Claude gives a named teammate the id `a<name>-<16 hex>`. The exact length rejects a UUID that starts with `a`. */
const NAMED_AGENT_ID = /^a(.+)-[0-9a-f]{16}$/

/** A name or description the model wrote, as one bounded line; undefined when it names nothing. */
export function readClaudeSubagentLabel(value: unknown): string | undefined {
  const line = normalizeOptionalField(value, AGENT_STATUS_TOOL_INPUT_MAX_LENGTH)
  return line && usableAgentChildLabel(toSafeDisplayLine(line))
}

/** The label in an Agent call's input or in the metadata file Claude writes from it. */
export function readClaudeSubagentNameOrDescription(
  launch: Record<string, unknown>
): string | undefined {
  return readClaudeSubagentLabel(launch.name) ?? readClaudeSubagentLabel(launch.description)
}

/** The agent's own name, else what it was launched to do. Every source is keyed by the agent's id. */
export function claudeSubagentLabel(agent: {
  id: string
  description: string | undefined
  launched: ClaudeLaunchedBackgroundTasks | undefined
}): string | undefined {
  return (
    readClaudeSubagentLabel(NAMED_AGENT_ID.exec(agent.id)?.[1]) ??
    agent.launched?.get(agent.id)?.label ??
    agent.description
  )
}
