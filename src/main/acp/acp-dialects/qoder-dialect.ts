import { z } from 'zod'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpDialect } from './acp-dialect'

const toolMetaSchema = z.looseObject({
  _meta: z.looseObject({
    qoder: z.looseObject({ toolName: z.string().min(1) })
  })
})

const terminalExitMetaSchema = z.looseObject({
  _meta: z.looseObject({
    terminal_exit: z.looseObject({ exit_code: z.number().int() })
  })
})

const replayedShellOutputSchema = z.looseObject({
  kind: z.literal('completed'),
  stdout: z.string(),
  stderr: z.string().optional(),
  exitCode: z.number().int()
})

const FAILED_BASH_EXIT_RE = /^Exit code (-?\d+)(?:\r?\n([\s\S]*))?$/
const FENCED_TEXT_RE = /^```[^\r\n]*\r?\n([\s\S]*)\r?\n```$/

function stripTextContent(content: ToolCallUpdate['content']): ToolCallUpdate['content'] {
  return content?.filter((block) => !(block.type === 'content' && block.content.type === 'text'))
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  // Pending tool calls echo pretty-printed rawInput JSON as a text content block; keep diff/terminal blocks only.
  if (update.status === 'pending' && update.rawOutput === undefined && update.content) {
    return { ...update, content: stripTextContent(update.content) }
  }

  // session/load replays Bash results as a structured record alongside a fenced JSON console block.
  const replayed = replayedShellOutputSchema.safeParse(update.rawOutput).data
  if (replayed) {
    return {
      ...update,
      status: replayed.exitCode === 0 ? update.status : 'failed',
      rawOutput: {
        stdout: replayed.stdout,
        ...(replayed.stderr ? { stderr: replayed.stderr } : {}),
        exitCode: replayed.exitCode
      },
      content: stripTextContent(update.content)
    }
  }

  // Live Bash completion carries the exit code in `_meta.terminal_exit`.
  const terminalExit = terminalExitMetaSchema.safeParse(update).data
  if (terminalExit) {
    const exitCode = terminalExit._meta.terminal_exit.exit_code
    return {
      ...update,
      status: exitCode === 0 ? update.status : 'failed',
      rawOutput: {
        stdout: typeof update.rawOutput === 'string' ? update.rawOutput : '',
        exitCode
      }
    }
  }

  // Live failed Bash omits `_meta.terminal_exit` and prefixes rawOutput with `Exit code N\n`.
  if (update.status === 'failed' && typeof update.rawOutput === 'string') {
    const failedBash = FAILED_BASH_EXIT_RE.exec(update.rawOutput)
    if (failedBash) {
      return {
        ...update,
        rawOutput: {
          stdout: failedBash[2] ?? '',
          exitCode: Number(failedBash[1])
        },
        content: stripTextContent(update.content)
      }
    }
  }

  // Drop redundant markdown code-fence wrappers when rawOutput already holds the exact text.
  if (typeof update.rawOutput === 'string' && update.content?.length === 1) {
    const only = update.content[0]
    if (only.type === 'content' && only.content.type === 'text') {
      const fenced = FENCED_TEXT_RE.exec(only.content.text)
      if (fenced && fenced[1] === update.rawOutput) {
        return { ...update, content: [] }
      }
    }
  }

  return update
}

export const QODER_ACP_DIALECT: AcpDialect = {
  normalizeToolUpdate,
  // Titles carry the call's input (command or file path); the tool name sits in `_meta.qoder`.
  toolName: (update) => toolMetaSchema.safeParse(update).data?._meta.qoder.toolName,
  // Keep session lifecycle, permission, model and sign-in changes under Orca's chat controller.
  withheldCommands: [
    'clear',
    'new',
    'fork',
    'branch',
    'login',
    'logout',
    'compact',
    'model',
    'permissions',
    'rewind',
    'rename'
  ]
}
