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

/** Builds a bounded approval summary: shell commands render fenced on markdown connectors and plain on Telegram and iMessage. */
export function formatConnectorApprovalSummary(
  body: ApprovalBody,
  tool: string,
  options: { markdown: boolean }
): string | undefined {
  const description = body.description?.trim() ?? ''
  const rawDetail = body.detail?.trim() ?? ''
  const shell = readShellApprovalDetail(rawDetail, body.toolName ?? tool, description || undefined)
  const isCommand = shell !== null || isCommandToolName(body.toolName ?? tool)
  const inBlock = options.markdown && isCommand
  const command = shell?.command ?? rawDetail
  const others = shell?.otherArguments ?? ''
  const join = (parts: string[], by: string) => parts.filter(Boolean).join(by)
  // What stands under the description, given its words that are shown. A word cut short is no command.
  const detailUnder = (shown: string): string => {
    const has = [shown, description].every((text) => descriptionContainsCommand(text, command))
    return join([has ? '' : command, has && shown.includes(others) ? '' : others], '\n')
  }

  let detail = detailUnder(description)
  const whole = join([description, detail && inBlock ? fenced(detail) : detail], '\n\n')
  if (Buffer.byteLength(whole) <= CONNECTOR_PROMPT_LIMITS.maxTextBytes) {
    return whole || undefined
  }
  // Words are missing from here on, so the line's room is taken first.
  const room = CONNECTOR_PROMPT_LIMITS.maxTextBytes - Buffer.byteLength(PROMPT_CUT_LINE)
  let words = fitPromptWords(description, room)
  detail = detailUnder(words)
  if (detail) {
    // The description makes room for the whole detail, else for the command, else for most of it.
    const shape = inBlock ? fenced : closeBlock
    const beside = (text: string) => room - Buffer.byteLength(`\n\n${shape(text)}`)
    const third = Math.floor(room / 3)
    const budgets = [beside(detailUnder('')), Math.min(third, beside(command)), third]
    words = fitPromptWords(description, budgets.find((budget) => budget >= -2) ?? third)
    const left = room - (words ? Buffer.byteLength(`${words}\n\n`) : 0)
    detail = fitPromptWords(detailUnder(words), left, shape)
  }
  return `${join([words, detail], '\n\n')}${PROMPT_CUT_LINE}`
}
