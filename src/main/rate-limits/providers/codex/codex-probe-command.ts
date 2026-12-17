import type { StructuredAgentCommand } from '../../../native-chat/agent-launch/structured-agent-command-resolution'

type CodexProbeCommand = Pick<StructuredAgentCommand, 'command' | 'prefixArgs'>
type CodexCommandResolver = () => Promise<CodexProbeCommand | null>

let codexCommandResolver: CodexCommandResolver | null = null

/** Read per probe: the Codex Command chats launch with, or null to keep default discovery (#68275). */
export function setCodexCommandResolver(resolver: CodexCommandResolver | null): void {
  codexCommandResolver = resolver
}

export function resolveConfiguredCodexCommand(): Promise<CodexProbeCommand | null> {
  return codexCommandResolver?.() ?? Promise.resolve(null)
}
