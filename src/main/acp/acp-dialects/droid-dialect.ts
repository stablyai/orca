import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect } from './acp-dialect'
import { droidToolSubagents } from './droid-subagents'

const SHELL_EXIT_LINE = /(?:^|\n)\[Process exited with code (-?\d+)\]$/u
const SHELL_FAILURE_LINE = /^Error: Command failed \(exit code: -?\d+\)(?:\n|$)/u
const SHELL_SILENT_SUCCESS = 'Command completed successfully'
const promptWhileRunningSchema = lazyZodSchema(() =>
  z.looseObject({ factory: z.looseObject({ promptWhileRunning: z.literal(true) }) })
)

// Execute's result is one string: output, then an exit line; a failure also opens with an error line.
export function droidShellResult(output: string): { stdout: string; exitCode: number } | null {
  const exit = SHELL_EXIT_LINE.exec(output)
  if (!exit) {
    return null
  }
  // Trimmed by hand: a regex over a long run of blank lines backtracks quadratically.
  let end = exit.index
  while (end > 0 && output[end - 1] === '\n') {
    end--
  }
  const stdout = output.slice(0, end).replace(SHELL_FAILURE_LINE, '')
  return { stdout: stdout === SHELL_SILENT_SUCCESS ? '' : stdout, exitCode: Number(exit[1]) }
}

// The result string is repeated as a text block.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  const output = update.rawOutput
  const shell =
    typeof output === 'string' && (update.status === 'completed' || update.status === 'failed')
      ? droidShellResult(output)
      : null
  if (!shell) {
    return update
  }
  return {
    ...update,
    rawOutput: shell,
    content: update.content?.filter(
      (block) =>
        !(
          block.type === 'content' &&
          block.content.type === 'text' &&
          block.content.text === output
        )
    )
  }
}

export const DROID_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  normalizeToolUpdate,
  toolSubagents: droidToolSubagents,
  // Droid's commands are all skills: its own, the user's and the project's.
  skillDescription: ({ description }) => description,
  // Droid 1.33 reads a prompt sent mid-turn at its next model step, then answers both together.
  promptSteers: true,
  promptSteering: {
    live: true,
    supported: ({ agentCapabilities }) =>
      promptWhileRunningSchema.safeParse(agentCapabilities?._meta).success
  },
  steerReadEndsPrompt: true
}
