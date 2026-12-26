import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { AgentProcessIdentity } from '#shared/agent-status/process/agent-process-presence'
import {
  cliWriterExecutionMatcher,
  type CliWriterExecutionMatches,
  deriveCliWriterTopology
} from './cli-writer-observation'

/** Which execution host each pane's conversation is written on, checked against the terminal's own run. */
export class CliWriterExecutions {
  private matches: CliWriterExecutionMatches | null = null

  setMatcher(...args: Parameters<typeof cliWriterExecutionMatcher>): void {
    this.matches = cliWriterExecutionMatcher(...args)
  }

  /** `row` with the topology it may claim over `baseline`. */
  derive<T extends AgentHookEventPayload>(
    row: T,
    baseline: AgentHookEventPayload | undefined,
    newRun = false,
    sender: AgentProcessIdentity | undefined = row.agentPresence?.process
  ): T {
    return deriveCliWriterTopology(row, baseline, this.matches, newRun, sender)
  }
}
