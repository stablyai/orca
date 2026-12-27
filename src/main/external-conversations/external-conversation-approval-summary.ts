// Formats and bounds tool approval summaries for connector prompts (markdown fences vs plain text).
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readShellApprovalDetail } from '#shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { CONNECTOR_PROMPT_LIMITS } from '#shared/connectors/connector-cloud-contract'
import { isCommandToolName } from '#shared/native-chat/tools/native-chat-tool-activity'
import { cutPromptText, PROMPT_CUT_LINE, promptStart } from './cut-prompt-text'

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

function formatCodeBlock(text: string, maxBytes: number): string {
  let block = fenced(text)
  for (let room = maxBytes; Buffer.byteLength(block) > maxBytes; room -= 3) {
    block = `${fenced(promptStart(text, room))}${PROMPT_CUT_LINE}`
  }
  return block
}

/** Builds a bounded approval summary: shell commands render fenced on markdown connectors and plain on Telegram and iMessage. */
export function formatConnectorApprovalSummary(
  body: ApprovalBody,
  tool: string,
  options: { markdown: boolean }
): string | undefined {
  const description = body.description?.trim() || undefined
  const rawDetail = body.detail?.trim() || undefined
  const shell = rawDetail
    ? readShellApprovalDetail(rawDetail, body.toolName ?? tool, description)
    : null
  const isCommand = shell !== null || isCommandToolName(body.toolName ?? tool)
  const limit = CONNECTOR_PROMPT_LIMITS.maxTextBytes
  const formatDetail = (text: string, budget: number): string =>
    options.markdown && isCommand ? formatCodeBlock(text, budget) : cutPromptText(text, budget)

  let detail: string | undefined
  if (shell) {
    const visibleDesc = description ? cutPromptText(description, limit) : undefined
    if (visibleDesc && descriptionContainsCommand(visibleDesc, shell.command)) {
      detail =
        shell.otherArguments && !visibleDesc.includes(shell.otherArguments)
          ? shell.otherArguments
          : undefined
    } else {
      detail = shell.otherArguments ? `${shell.command}\n${shell.otherArguments}` : shell.command
    }
  } else {
    detail =
      rawDetail &&
      !(description && descriptionContainsCommand(cutPromptText(description, limit), rawDetail))
        ? rawDetail
        : undefined
  }

  if (description && detail) {
    const separator = '\n\n'
    const sepBytes = Buffer.byteLength(separator, 'utf-8')
    const fullDetail = formatDetail(detail, limit)
    if (
      Buffer.byteLength(description, 'utf-8') + sepBytes + Buffer.byteLength(fullDetail, 'utf-8') <=
      limit
    ) {
      return `${description}${separator}${fullDetail}`
    }
    // Cap verbose prose first so the shell command / detail is never pushed out.
    const clippedDesc = cutPromptText(description, Math.floor(limit / 3), undefined, '\n…')
    const effectiveDetail =
      shell &&
      descriptionContainsCommand(description, shell.command) &&
      !descriptionContainsCommand(clippedDesc, shell.command)
        ? shell.otherArguments
          ? `${shell.command}\n${shell.otherArguments}`
          : shell.command
        : detail
    const remaining = Math.max(0, limit - Buffer.byteLength(clippedDesc, 'utf-8') - sepBytes)
    return `${clippedDesc}${separator}${formatDetail(effectiveDetail, remaining)}`
  }
  if (detail) {
    return formatDetail(detail, limit)
  }
  return description ? cutPromptText(description, limit) : undefined
}
