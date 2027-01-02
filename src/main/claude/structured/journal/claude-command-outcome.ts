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
  result: ClaudeToolResult,
  receipt?: Record<string, unknown> | null
): { output: string } & Pick<NativeChatToolMetadata, 'exitCode' | 'commandSucceeded'> {
  if (
    !result.failed &&
    isClaudeCommandTool(tool) &&
    receipt?.interrupted === false &&
    typeof receipt.stdout === 'string' &&
    typeof receipt.stderr === 'string' &&
    !receipt.isAsync &&
    !receipt.backgroundTaskId &&
    !receipt.taskId &&
    !receipt.backgroundedByUser &&
    receipt.timedOutAfterMs == null &&
    receipt.returnCodeInterpretation == null &&
    (receipt.exitCode == null || receipt.exitCode === 0) &&
    !(
      tool.input &&
      typeof tool.input === 'object' &&
      'run_in_background' in tool.input &&
      tool.input.run_in_background
    )
  ) {
    return { output: result.output, commandSucceeded: true }
  }
  const exit = result.failed && isClaudeCommandTool(tool) ? EXIT_LINE.exec(result.output) : null
  return exit
    ? { output: result.output.slice(exit[0].length), exitCode: Number(exit[1]) }
    : { output: result.output }
}
