import type { RuntimeTerminalRead } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrchestrationWorkerReadResult } from '../../../shared/orchestration/workers/orchestration-worker-output'
import { formatWorkerTranscriptMessage } from '../../../shared/native-chat/transcript/worker-transcript-text'
import { stripAnsiEscapeSequences } from '../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { toSafeDisplayLine } from '../../../shared/text/display-text-safety'

export type LegacyWorkerReadResult = {
  dispatchId: string
  terminal: RuntimeTerminalRead
}

export type WorkerStartReceipt = {
  mode?: { detail: string }
  run?: { id: string; objective: string; created: boolean }
  taskId: string
  dispatchId: string
  state: string
  failedStage?: string
  lastError?: string
  warning?: string
  effects?: unknown[]
  residualResources?: unknown[]
  nextCommands?: string[]
  /** `--item`: the item the worker was linked to. */
  linkedItem?: LinkedItem
  /** `--create-item-*`: the bot item created atomically before starting the worker. */
  createdItem?: CreatedBotItemReceipt
}

type LinkedItem = { number: number; title: string; chatTitle: string | null }

export type CreatedBotItemReceipt = {
  number: number
  uid: string
  title: string
  status: string
  retained?: true
  canceled?: boolean
  cancelError?: string
}

/** Printed on every link so a wrong `--item` number is seen at once. */
export function formatLinkedItem(item: LinkedItem): string {
  const chat = item.chatTitle ? ` (owned by chat ${JSON.stringify(item.chatTitle)})` : ''
  return `Linked to item ${item.number} ${JSON.stringify(item.title)}${chat}`
}

export function formatCreatedItem(item: CreatedBotItemReceipt, chatTitle?: string | null): string {
  if (item.retained) {
    return `Created item ${item.number} ${JSON.stringify(item.title)} (kept open; start outcome unconfirmed)`
  }
  if (item.canceled === true) {
    return `Created item ${item.number} ${JSON.stringify(item.title)} (canceled after worker start failed)`
  }
  if (item.canceled === false) {
    return `Created item ${item.number} ${JSON.stringify(item.title)} (still open; cleanup failed: ${item.cancelError ?? 'unknown error'})`
  }
  if (item.cancelError) {
    return `Created item ${item.number} ${JSON.stringify(item.title)} (cancellation unconfirmed: ${item.cancelError})`
  }
  const chat = chatTitle ? ` (owned by chat ${JSON.stringify(chatTitle)})` : ''
  return `Created and linked item ${item.number} ${JSON.stringify(item.title)}${chat}`
}

export function formatWorkerStart(value: WorkerStartReceipt): string {
  const lines = [`Worker ${value.dispatchId} [${value.state}] for ${value.taskId}`]
  if (value.createdItem) {
    lines.push(formatCreatedItem(value.createdItem, value.linkedItem?.chatTitle))
  } else if (value.linkedItem) {
    lines.push(formatLinkedItem(value.linkedItem))
  }
  if (value.run) {
    lines.push(
      `${value.run.created ? 'Created and bound Run' : 'In Run'} ${value.run.id}: ${value.run.objective}`
    )
  }
  // Show the mode that actually ran so a fallback from the user's default is visible.
  if (value.mode) {
    lines.push(value.mode.detail)
  }
  const workspace = createdWorkspaceName(value.effects)
  if (workspace) {
    lines.push(`Created workspace: ${workspace}`)
  }
  if (value.lastError) {
    lines.push(`${value.failedStage ?? 'start'}: ${value.lastError}`)
  }
  const warning = value.warning ? toSafeDisplayLine(stripAnsiEscapeSequences(value.warning)) : ''
  if (warning) {
    lines.push(`Warning: ${warning}`)
  }
  if (value.state !== 'ready' && (value.state === 'outcome_unknown' || value.effects?.length)) {
    lines.push(`Effects: ${JSON.stringify(value.effects ?? [])}`)
  }
  if (
    value.state !== 'ready' &&
    (value.state === 'outcome_unknown' || value.residualResources?.length)
  ) {
    lines.push(`Residual resources: ${JSON.stringify(value.residualResources ?? [])}`)
  }
  if (value.state !== 'ready') {
    lines.push(...(value.nextCommands ?? []).map((command) => `Next command: ${command}`))
  }
  return lines.join('\n')
}

/** Only a created worktree's effect carries a name; older hosts omit it. */
function createdWorkspaceName(effects: unknown[] | undefined): string | undefined {
  for (const effect of effects ?? []) {
    if (
      typeof effect === 'object' &&
      effect !== null &&
      'kind' in effect &&
      effect.kind === 'worktree' &&
      'name' in effect &&
      typeof effect.name === 'string'
    ) {
      return effect.name
    }
  }
  return undefined
}

export function formatWorkerRead(
  value: OrchestrationWorkerReadResult | LegacyWorkerReadResult
): string {
  if (!('source' in value)) {
    return value.terminal.tail.join('\n')
  }
  const details = formatWorkerReadDetails(value)
  const output =
    value.source === 'terminal'
      ? value.terminal.tail.join('\n')
      : value.transcript.messages
          .flatMap((message) => formatWorkerTranscriptMessage(message) ?? [])
          .join('\n\n')
  if (output) {
    return `${details}\n\n${output}`
  }
  const emptyMessage =
    value.source === 'transcript'
      ? 'No transcript messages returned. This exact transcript read did not request terminal evidence.'
      : 'No terminal output returned.'
  return `${details}\n\n${emptyMessage}`
}

function formatWorkerReadDetails(value: OrchestrationWorkerReadResult): string {
  const source =
    value.source === 'transcript'
      ? `Source: transcript (provider=${value.provider})`
      : 'Source: terminal'
  const lines = [source]
  if (value.status?.worker) {
    lines.push(`Worker: ${value.status.worker}`)
  }
  lines.push(`Archived: ${value.archived === true}`)
  // PTY liveness and agent liveness are separate verdicts.
  if (value.status?.liveness) {
    lines.push(`Terminal liveness: ${value.status.liveness}`)
  }
  if (value.projection) {
    lines.push(`Agent liveness: ${value.projection.liveness.verdict}`)
  }
  if (value.sourceExact !== undefined) {
    lines.push(`Source exact: ${value.sourceExact}`)
  }
  if (value.fallbackReason) {
    lines.push(`Fallback reason: ${value.fallbackReason}`)
  }
  if (value.contentComplete !== undefined) {
    lines.push(`Content complete: ${value.contentComplete}`)
  }
  if (value.clipping?.length) {
    lines.push(`Clipping: ${value.clipping.join(', ')}`)
  }
  lines.push(
    value.cursor
      ? `Continuation cursor (opaque; pass unchanged to --cursor): ${value.cursor}`
      : 'Continuation cursor: unavailable'
  )
  lines.push(...(value.warnings ?? []).map((warning) => `Warning: ${warning}`))
  return lines.join('\n')
}

export type WorkerReleaseReceipt = {
  dispatchId: string
  state: string
  reason?: string
  processAction: string
  archive: { source: string | null; status: string | null } | null
  recovery?: string
  lastError?: string
}

export function formatWorkerRelease(value: WorkerReleaseReceipt): string {
  const head = `Worker ${value.dispatchId} terminal [${value.state}]`
  const lines = [
    `${head}${value.reason ? ` reason=${value.reason}` : ''} process=${value.processAction}`
  ]
  if (value.archive) {
    lines.push(`archive ${value.archive.source ?? 'none'} [${value.archive.status ?? 'unknown'}]`)
  }
  if (value.lastError) {
    lines.push(value.lastError)
  }
  if (value.recovery) {
    lines.push(value.recovery)
  }
  return lines.join('\n')
}
