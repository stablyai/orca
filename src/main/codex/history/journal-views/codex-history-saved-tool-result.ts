import type {
  AgentJournalBoundedPayload,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { codexItemBody } from '../../structured/items/codex-structured-item-translation'
import { readCodexCappedOutputMeta } from '../../structured/items/codex-item-result-readers'
import { CODEX_OUTPUT_PREFIX, historyToolOutputText } from './codex-history-source-facts'
import {
  isCapCut,
  matchesSavedPrefix,
  isWholeOfCutOutput
} from '../../../native-chat/agent-session-journal/output/journal-tool-output-cap'
import type { CodexThreadItem } from '../../structured/items/codex-thread-item-identity'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { readCodexCollabStates } from '../../structured/items/codex-collab-agent-tool-call'

/** What a saved tool row still leaves open for the provider's own record to settle. */
type SavedToolStanding = {
  ranByHelper: boolean
  /** Written from a snapshot that can precede the helper's full history. */
  snapshot: boolean
  /** Shows a running preview, so its output may still change. */
  preview: boolean
  /** The provider adds an exit code to output it repeats exactly. */
  addsExitCode: boolean
  provisional: boolean
}

function savedToolStanding(
  item: CodexThreadItem,
  body: AgentJournalToolCallItem,
  ranByHelper: boolean,
  outputText: string | null
): SavedToolStanding {
  const snapshot = ranByHelper && Boolean(body.codexHelperSnapshot)
  const preview =
    snapshot ||
    (ranByHelper &&
      Boolean(body.codexHelperPreview || (body.output?.truncated && !isCapCut(body.output))))
  return {
    ranByHelper,
    snapshot,
    preview,
    addsExitCode:
      body.exitCode == null && item.exitCode != null && body.output?.head === outputText,
    provisional: snapshot || (preview && body.exitCode == null)
  }
}

/** Fills the sparse item in place; false means it contradicts the saved row. */
export function constrainToolResult(
  item: CodexThreadItem,
  body: AgentJournalToolCallItem,
  ranByHelper: boolean,
  turnId: string | undefined
): boolean {
  const owner = ranByHelper && body.codexHelperTurnId
  if (owner && turnId && owner !== turnId) {
    return true
  }
  const output = historyToolOutputText(item)
  const standing = savedToolStanding(item, body, ranByHelper, ranByHelper ? output : null)
  if (contradictsSavedState(item, body, standing) || !constrainExitCode(item, body, standing)) {
    return false
  }
  if (
    (item.type === 'commandExecution' || item.type === 'dynamicToolCall') &&
    body.durationMs !== undefined &&
    item.durationMs === undefined
  ) {
    item.durationMs = body.durationMs
  }
  return constrainToolOutput(item, body, standing, output)
}

function contradictsSavedState(
  item: CodexThreadItem,
  body: AgentJournalToolCallItem,
  { snapshot, provisional, addsExitCode }: SavedToolStanding
): boolean {
  if (item.status === 'inProgress') {
    return body.state !== 'running'
  }
  if (body.state === 'completed') {
    return (
      !provisional &&
      !addsExitCode &&
      ['failed', 'interrupted', 'declined'].includes(String(item.status))
    )
  }
  return (
    body.state === 'failed' &&
    (!provisional || (snapshot && item.exitCode == null)) &&
    item.status === 'completed' &&
    item.error == null &&
    (item.exitCode == null || item.exitCode === 0)
  )
}

function constrainExitCode(
  item: CodexThreadItem,
  body: AgentJournalToolCallItem,
  { snapshot, addsExitCode }: SavedToolStanding
): boolean {
  const exit = addsExitCode ? undefined : body.exitCode
  if (exit === undefined) {
    return true
  }
  if (!snapshot && item.exitCode !== undefined && item.exitCode !== exit) {
    return false
  }
  const status = item.status ?? body.state
  const keepExit = !snapshot || (item.exitCode == null && status === body.state)
  if (keepExit && item.type === 'commandExecution') {
    item.exitCode = exit
  }
  return true
}

function constrainToolOutput(
  item: CodexThreadItem,
  body: AgentJournalToolCallItem,
  { ranByHelper, preview, addsExitCode }: SavedToolStanding,
  output: string | null
): boolean {
  const saved = body.output
  if (!saved) {
    return true
  }
  const extension =
    (body.codexHelperSnapshot || isCapCut(saved)) &&
    CODEX_OUTPUT_PREFIX in item &&
    item[CODEX_OUTPUT_PREFIX] === saved.digest
  if (saved.truncated) {
    if (
      !extension &&
      (!ranByHelper || (addsExitCode && !preview)) &&
      isCapCut(saved) &&
      body.state !== 'running' &&
      output !== null
    ) {
      const capped = readCodexCappedOutputMeta(item, output)
      if (
        body.codexHelperSnapshot &&
        (capped?.byteLength ?? Buffer.byteLength(output)) < saved.byteLength &&
        matchesSavedPrefix(saved, output)
      ) {
        return true
      }
      return capped?.digest === saved.digest && capped.byteLength === saved.byteLength
    }
    if (item.type === 'collabAgentToolCall') {
      holdCutHelperMessage(item, saved)
    }
    return true
  }
  if (output !== null && output !== saved.head) {
    return (
      !!extension ||
      body.state === 'running' ||
      preview ||
      (!!body.codexHelperSnapshot && output.startsWith(saved.head))
    )
  }
  const mayStillReport = output === null && ranByHelper && (preview || body.state === 'running')
  const failedMcpCall = item.type === 'mcpToolCall' && item.error != null
  if (!mayStillReport && !failedMcpCall) {
    holdSavedOutput(item, saved.head)
  }
  return true
}

function holdSavedOutput(item: CodexThreadItem, text: string): void {
  switch (item.type) {
    case 'commandExecution':
      item.aggregatedOutput = text
      break
    case 'mcpToolCall':
      if (item.error == null) {
        item.result = { content: [{ type: 'text', text }] }
      } else {
        item.error = { ...readRecord(item.error), message: text }
      }
      break
    case 'dynamicToolCall':
      item.contentItems = [{ type: 'inputText', text }]
      break
  }
}

/** A helper call whose one message ends the saved cut output holds that message's part of the cut copy. */
function holdCutHelperMessage(item: CodexThreadItem, saved: AgentJournalBoundedPayload): void {
  const reported = readCodexCollabStates(item).filter((state) => state.message)
  const message = reported.length === 1 ? reported[0].message : null
  const rebuilt = codexItemBody(item)
  const whole = rebuilt?.kind === 'tool-call' ? rebuilt.output?.head : undefined
  if (!message || whole === undefined || !whole.endsWith(message)) {
    return
  }
  const prefix = whole.slice(0, whole.length - message.length)
  if (!saved.head.startsWith(prefix) || !isWholeOfCutOutput(whole, saved)) {
    return
  }
  const snapshots = readRecord(item.agentsStates)
  const { threadId } = reported[0]
  item.agentsStates = {
    ...snapshots,
    [threadId]: { ...readRecord(snapshots[threadId]), message: saved.head.slice(prefix.length) }
  }
}
