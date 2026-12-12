// Formats and bounds tool approval summaries for connector prompts (markdown fences vs plain text).
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readShellApprovalDetail } from '../../shared/agent-session/requests/prompts/agent-session-approval-shell-detail'
import { CONNECTOR_PROMPT_LIMITS } from '../../shared/connectors/connector-cloud-contract'
import { isCommandToolName } from '../../shared/native-chat/tools/native-chat-tool-activity'

type ApprovalBody = Extract<AgentJournalRenderItem['body'], { kind: 'approval' }>

function clipUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, 'utf-8') <= maxBytes) {
    return text
  }
  const ellipsisBytes = Buffer.byteLength('…', 'utf-8')
  const budget = Math.max(0, maxBytes - ellipsisBytes)
  let out = ''
  let bytes = 0
  for (const char of text) {
    const next = Buffer.byteLength(char, 'utf-8')
    if (bytes + next > budget) {
      break
    }
    bytes += next
    out += char
  }
  return `${out.trimEnd()}…`
}

function longestBacktickRun(value: string): number {
  return Math.max(0, ...(value.match(/`+/g)?.map((run) => run.length) ?? []))
}

function formatCodeBlock(text: string, maxBytes: number): string {
  let fence = '`'.repeat(Math.max(3, longestBacktickRun(text) + 1))
  let overhead = fence.length * 2 + 2
  let inner = clipUtf8(text, Math.max(0, maxBytes - overhead))
  fence = '`'.repeat(Math.max(3, longestBacktickRun(inner) + 1))
  overhead = fence.length * 2 + 2
  if (Buffer.byteLength(inner, 'utf-8') + overhead > maxBytes) {
    inner = clipUtf8(text, Math.max(0, maxBytes - overhead))
  }
  return `${fence}\n${inner}\n${fence}`
}

/** Builds a bounded approval summary: shell commands render fenced on markdown connectors and plain on Telegram. */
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
    options.markdown && isCommand ? formatCodeBlock(text, budget) : clipUtf8(text, budget)

  let detail: string | undefined
  if (shell) {
    const visibleDesc = description ? clipUtf8(description, limit) : undefined
    if (visibleDesc?.includes(shell.command)) {
      detail =
        shell.otherArguments && !visibleDesc.includes(shell.otherArguments)
          ? shell.otherArguments
          : undefined
    } else {
      detail = shell.otherArguments ? `${shell.command}\n${shell.otherArguments}` : shell.command
    }
  } else {
    detail =
      rawDetail && !(description && clipUtf8(description, limit).includes(rawDetail))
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
    const clippedDesc = clipUtf8(description, Math.floor(limit / 3))
    const effectiveDetail =
      shell && description.includes(shell.command) && !clippedDesc.includes(shell.command)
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
  return description ? clipUtf8(description, limit) : undefined
}
