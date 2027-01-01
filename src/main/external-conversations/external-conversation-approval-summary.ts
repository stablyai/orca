// Formats and bounds tool approval summaries for connector prompts (markdown fences vs plain text).
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readShellApprovalDetail } from '#shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { isPlanApprovalSubject } from '#shared/agent-session/requests/prompts/agent-session-approval-subject'
import { CONNECTOR_PROMPT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import { CODEX_WRITE_STDIN_TITLE } from '#shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { CODEX_COMMAND_TITLE } from '../codex/structured/prompts/codex-structured-prompt-items'
import { closeBlock, fitPromptWords, PROMPT_CUT_LINE } from './cut-prompt-text'

export type ApprovalBody = Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>

const BEFORE_CMD_BOUNDARY = /[\s`'"([:]/
const AFTER_CMD_BOUNDARY = /[\s`'")\],.;!?]/

/** Where the description names the command, or -1. */
function commandIn(description: string, command: string): number {
  if (!command) {
    return -1
  }
  let from = 0
  while (from <= description.length - command.length) {
    const idx = description.indexOf(command, from)
    if (idx === -1) {
      return -1
    }
    const before = idx === 0 ? '' : description[idx - 1]!
    const after =
      idx + command.length === description.length ? '' : description[idx + command.length]!
    if (
      (before === '' || BEFORE_CMD_BOUNDARY.test(before)) &&
      (after === '' || AFTER_CMD_BOUNDARY.test(after))
    ) {
      return idx
    }
    from = idx + 1
  }
  return -1
}

/** In a block no sign of it can count as formatting. */
export function fenced(inner: string): string {
  const runs = inner.match(/`+/g) ?? []
  const fence = '`'.repeat(runs.reduce((longest, run) => Math.max(longest, run.length + 1), 3))
  return `${fence}\n${inner}\n${fence}`
}

const join = (parts: string[], by: string) => parts.filter(Boolean).join(by)

/** The command stands before the words in a block, after them in plain text. */
const inOrder = (words: string, detail: string, inBlock: boolean) =>
  join(inBlock ? [detail, words] : [words, detail], '\n\n')

/** Gives the words up to a third of the room and the command the rest; the last line says some are missing. */
function cutSummary(
  words: string,
  { command, others }: { command: string; others: string },
  inBlock: boolean
): string {
  // The line's room comes first, and the detail always stands on its own.
  const room = CONNECTOR_PROMPT_LIMITS.maxTextBytes - Buffer.byteLength(PROMPT_CUT_LINE)
  const detail = join([command, others], '\n')
  const shape = inBlock ? fenced : closeBlock
  const third = Math.floor(room / 3)
  // Below -2, not even the text alone fits.
  const beside = [detail, command]
    .map((text) => Math.min(third, room - Buffer.byteLength(`\n\n${shape(text)}`)))
    .find((budget) => budget >= -2)
  const kept = fitPromptWords(words, detail ? (beside ?? third) : room)
  const left = room - (kept ? Buffer.byteLength(`${kept}\n\n`) : 0)
  return `${inOrder(kept, detail && fitPromptWords(detail, left, shape), inBlock)}${PROMPT_CUT_LINE}`
}

/** Builds a bounded approval summary. On markdown connectors a command stands in a block, exactly as it
 *  runs, and before the description: nothing open there can let it out. Plain on Telegram and iMessage. */
export function formatConnectorApprovalSummary(
  body: ApprovalBody,
  tool: string,
  options: { markdown: boolean }
): string | undefined {
  const written = body.description?.trim() ?? ''
  const name = body.toolName ?? tool
  // A newline alone can submit the current line to a running terminal.
  const isStdin = name === CODEX_WRITE_STDIN_TITLE
  const stored = body.detail && (isStdin || body.detail.trim()) ? body.detail : ''
  const shell = readShellApprovalDetail(stored, name, written || undefined)
  const isCommand =
    !isPlanApprovalSubject(body.subject) &&
    (shell !== null || isCommandToolName(name) || name === CODEX_COMMAND_TITLE || isStdin)
  const inBlock = options.markdown && isCommand
  const command = shell?.rawCommand ?? (isCommand ? stored : stored.trim())
  const others = shell?.otherArguments ?? ''
  // In a block the command stands anyway; elsewhere the description must have every sign of it.
  const sought = inBlock ? command.trim() : command
  const description = inBlock && written === sought ? '' : written
  const at = commandIn(description, sought)
  const has = at !== -1 && !inBlock
  const parts = [has ? '' : command, has && description.includes(others) ? '' : others]
  const under = join(parts, '\n')
  // The command once more is the first thing to go when there is no room.
  const once =
    inBlock && at !== -1
      ? `${description.slice(0, at)}this${description.slice(at + sought.length)}`
      : description
  for (const words of [description, once]) {
    const whole = inOrder(
      inBlock ? closeBlock(words) : words,
      under && inBlock ? fenced(under) : under,
      inBlock
    )
    if (Buffer.byteLength(whole) <= CONNECTOR_PROMPT_LIMITS.maxTextBytes) {
      return whole || undefined
    }
  }
  return cutSummary(once, { command, others }, inBlock)
}
