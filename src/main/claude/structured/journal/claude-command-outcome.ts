import type { NativeChatToolMetadata } from '#shared/native-chat/tools/native-chat-tool-identity'
import type { ClaudeToolResult, ClaudeToolUse } from './claude-structured-item-translation'

const COMMAND_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell'])
const EXIT_LINE = /^Exit code (\d{1,10})(?:\r?\n|$)/

export function isClaudeCommandTool(tool: Pick<ClaudeToolUse, 'name'>): boolean {
  return COMMAND_TOOLS.has(tool.name)
}

/** Claude writes a failed command's exit code as the first line of its output. */
export function claudeCommandOutcome(
  tool: ClaudeToolUse,
  result: ClaudeToolResult
): { output: string } & Pick<NativeChatToolMetadata, 'exitCode'> {
  const exit = result.failed && isClaudeCommandTool(tool) ? EXIT_LINE.exec(result.output) : null
  return exit
    ? { output: result.output.slice(exit[0].length), exitCode: Number(exit[1]) }
    : { output: result.output }
}
