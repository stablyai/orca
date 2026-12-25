import {
  analyzeAgentChoiceWords,
  type permissionOptionInventory
} from '../permissions/agent-permission-args'
import {
  tokenizeStartupCommand,
  type AgentStartupShell,
  type StartupCommandTokens
} from '../startup/tui-agent-startup-shell'
import type { TuiAgent } from '../catalog/tui-agent'

/** How one shell grammar reads the arguments. */
export type ChoiceArgsReading = {
  parsed: Extract<StartupCommandTokens, { ok: true }>
  analysis: ReturnType<typeof analyzeAgentChoiceWords>
  /** Token index by source offset. */
  offsets: ReadonlyMap<number, number>
}

export type ChoiceArgsSource = {
  readonly agent: TuiAgent
  readonly text: string
  readonly grammars: readonly AgentStartupShell[]
  readonly inventory: ReturnType<typeof permissionOptionInventory>
}

export function readChoiceArgs(
  { agent, text, inventory }: ChoiceArgsSource,
  shell: AgentStartupShell
): ChoiceArgsReading | null {
  const parsed = tokenizeStartupCommand(text, shell)
  return parsed.ok
    ? {
        parsed,
        analysis: analyzeAgentChoiceWords(agent, parsed.tokens, inventory),
        offsets: new Map(parsed.spans.map((span, index) => [span.start, index]))
      }
    : null
}
