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

function longestBacktickRun(value: string): number {
  return Math.max(0, ...(value.match(/`+/g)?.map((run) => run.length) ?? []))
}

function fenceForInner(inner: string): { fence: string; totalBytes: number } {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(inner) + 1))
  return { fence, totalBytes: Buffer.byteLength(inner, 'utf-8') + fence.length * 2 + 2 }
}

function formatCodeBlock(text: string, maxBytes: number): string {
  const maxInner = Math.max(0, maxBytes - 8)
  const initial = clipUtf8(text, maxInner)
  const initialFit = fenceForInner(initial)
  if (initialFit.totalBytes <= maxBytes) {
    return `${initialFit.fence}\n${initial}\n${initialFit.fence}`
  }
  // When embedded backticks enlarge the fence past maxBytes, binary-search the largest prefix that fits.
  let lo = 0
  let hi = maxInner
  let bestInner = clipUtf8(text, 0)
  let bestFence = fenceForInner(bestInner).fence
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2)
    const candidate = clipUtf8(text, mid)
    const fit = fenceForInner(candidate)
    if (fit.totalBytes <= maxBytes) {
      bestInner = candidate
      bestFence = fit.fence
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return `${bestFence}\n${bestInner}\n${bestFence}`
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
    options.markdown && isCommand ? formatCodeBlock(text, budget) : clipUtf8(text, budget)

  let detail: string | undefined
  if (shell) {
    const visibleDesc = description ? clipUtf8(description, limit) : undefined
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
      !(description && descriptionContainsCommand(clipUtf8(description, limit), rawDetail))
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
  return description ? clipUtf8(description, limit) : undefined
}
