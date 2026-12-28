// Formats and bounds tool approval summaries for connector prompts (markdown fences vs plain text).
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readShellApprovalDetail } from '#shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { CONNECTOR_PROMPT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { closeBlock, fitPromptWords, PROMPT_CUT_LINE } from './cut-prompt-text'

type ApprovalBody = Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>

const BEFORE_CMD_BOUNDARY = /[\s`'"([:]/
const AFTER_CMD_BOUNDARY = /[\s`'")\],.;!?]/

function descriptionContainsCommand(description: string, command: string): boolean {
  if (!command) {
    return false
  }
  let from = 0
  while (from <= description.length - command.length) {
    const idx = description.indexOf(command, from)
    if (idx === -1) {
      return false
    }
    const before = idx === 0 ? '' : description[idx - 1]!
    const after =
      idx + command.length === description.length ? '' : description[idx + command.length]!
    if (
      (before === '' || BEFORE_CMD_BOUNDARY.test(before)) &&
      (after === '' || AFTER_CMD_BOUNDARY.test(after))
    ) {
      return true
    }
    from = idx + 1
  }
  return false
}

function fenced(inner: string): string {
  const runs = inner.match(/`+/g) ?? []
  const fence = '`'.repeat(runs.reduce((longest, run) => Math.max(longest, run.length + 1), 3))
  return `${fence}\n${inner}\n${fence}`
}

/** Builds a bounded approval summary: shell commands render fenced on markdown connectors and plain on Telegram and iMessage.
 *  `exact`: whatever is approved stands in a block, where no sign of it can count as formatting. */
export function formatConnectorApprovalSummary(
  body: ApprovalBody,
  tool: string,
  options: { markdown: boolean; exact?: boolean }
): string | undefined {
  const { exact = false } = options
  const written = body.description?.trim() ?? ''
  const rawDetail = body.detail?.trim() || (exact ? written : '')
  const description = exact && written === rawDetail ? '' : written
  const shell = readShellApprovalDetail(rawDetail, body.toolName ?? tool, description || undefined)
  const isCommand = shell !== null || isCommandToolName(body.toolName ?? tool)
  const inBlock = options.markdown && (isCommand || exact)
  const command = shell?.command ?? rawDetail
  const others = shell?.otherArguments ?? ''
  const join = (parts: string[], by: string) => parts.filter(Boolean).join(by)
  const has = !exact && descriptionContainsCommand(description, command)
  const parts = [has ? '' : command, has && description.includes(others) ? '' : others]
  const under = join(parts, '\n')
  const whole = join([description, under && inBlock ? fenced(under) : under], '\n\n')
  if (Buffer.byteLength(whole) <= CONNECTOR_PROMPT_LIMITS.maxTextBytes) {
    return whole || undefined
  }
  // Words are missing from here on: the line's room comes first, and the detail always stands on its own.
  const room = CONNECTOR_PROMPT_LIMITS.maxTextBytes - Buffer.byteLength(PROMPT_CUT_LINE)
  const detail = join([command, others], '\n')
  const shape = inBlock ? fenced : closeBlock
  const third = Math.floor(room / 3)
  // Below -2, not even the text alone fits.
  const beside = [detail, command]
    .map((text) => Math.min(third, room - Buffer.byteLength(`\n\n${shape(text)}`)))
    .find((budget) => budget >= -2)
  const words = fitPromptWords(description, detail ? (beside ?? third) : room)
  const left = room - (words ? Buffer.byteLength(`${words}\n\n`) : 0)
  return `${join([words, detail && fitPromptWords(detail, left, shape)], '\n\n')}${PROMPT_CUT_LINE}`
}
