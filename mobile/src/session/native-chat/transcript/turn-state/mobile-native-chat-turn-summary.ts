// What a settled turn did, for the one line it folds to on a phone, and which of its rows stay out.
import {
  isBackgroundTaskBlock,
  isSubagentGroupBlock,
  isToolCallBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatToolRunClauses,
  type NativeChatToolRunClause
} from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-sentence'
import { withoutCompanionDiffs } from '../../../../../../src/shared/native-chat/tools/native-chat-companion-diff'
import { buildEditCards } from '../../../../../../src/shared/native-chat/tools/native-chat-edit-cards'
import { nativeChatToolRunOutcome } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-outcome'
import {
  normalizeBackgroundTaskState,
  withoutBackgroundTaskRows
} from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-background-task-row'
import {
  normalizeSubagentState,
  withoutSubagentGroupTwins
} from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import { isStoppedBeforeStartBlock } from '../../../../../../src/shared/native-chat/transcript/pending-sends/native-chat-stopped-before-start'
import type { NativeChatToolCategory } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'
import type { Translate } from '../../../../i18n/mobile-i18n'

export type MobileNativeChatTurnSummary = {
  /** Kinds of step and their counts: edits first, then in the order the turn first used them. */
  clauses: readonly NativeChatToolRunClause[]
  failed: number
}

/** A background command or subagent group that finished fine says nothing the turn's answer doesn't. */
function finishedFine(block: NativeChatBlock): boolean {
  if (isBackgroundTaskBlock(block)) {
    return normalizeBackgroundTaskState(block.state) === 'done'
  }
  return (
    isSubagentGroupBlock(block) &&
    block.agents.length > 0 &&
    block.agents.every((agent) => normalizeSubagentState(agent.state) === 'completed')
  )
}

/** On a phone a finished background command or subagent folds with its turn; one still running,
 *  failed or stopped stays out of the fold, as Orca cards always do. */
export function mobileNativeChatOutlivesTurn(message: NativeChatMessage, shared: boolean): boolean {
  if (!shared || isNativeChatOrcaCard(message)) {
    return shared
  }
  // An MCP app or a send stopped before it started outlives for its own reason.
  const otherReason = message.blocks.some(
    (block) =>
      isStoppedBeforeStartBlock(block) || (isToolCallBlock(block) && block.mcpApp !== undefined)
  )
  return (
    otherReason ||
    message.blocks.some(
      (block) =>
        (isBackgroundTaskBlock(block) || isSubagentGroupBlock(block)) && !finishedFine(block)
    )
  )
}

/** A row that only reports finished-fine background work: once its turn settles, the step that started
 *  it says the same, so the row draws nothing, folded or open. A subagent report stays when its launch
 *  step returned before the answer (`keepsSubagents`). */
export function mobileNativeChatReportsFinishedWork(
  message: NativeChatMessage,
  keepsSubagents = false
): boolean {
  const reports = message.blocks.filter(
    (block) => isBackgroundTaskBlock(block) || isSubagentGroupBlock(block)
  )
  if (
    reports.length === 0 ||
    !reports.every(finishedFine) ||
    (keepsSubagents && reports.some(isSubagentGroupBlock))
  ) {
    return false
  }
  // The host writes each report's plain-text twin for readers without these blocks; the twins are
  // matched against the reports, so they go before the reports do.
  return withoutSubagentGroupTwins(withoutBackgroundTaskRows(message.blocks)).every(
    (block) => isBackgroundTaskBlock(block) || isSubagentGroupBlock(block)
  )
}

export function mobileNativeChatTurnSummaries(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[]
): ReadonlyMap<string, MobileNativeChatTurnSummary> {
  const blocksByTurn = new Map<string, NativeChatBlock[]>()
  rows.forEach((row, index) => {
    const turnKey = turnKeys[index]
    if (turnKey === undefined || row.role !== 'assistant') {
      return
    }
    const tools = row.blocks.filter(
      (block) => block.type === 'tool-call' || block.type === 'tool-result'
    )
    if (tools.length > 0) {
      blocksByTurn.set(turnKey, [...(blocksByTurn.get(turnKey) ?? []), ...tools])
    }
  })
  const summaries = new Map<string, MobileNativeChatTurnSummary>()
  for (const [turnKey, blocks] of blocksByTurn) {
    const clauses = nativeChatToolRunClauses(withoutCompanionDiffs(blocks.filter(isToolCallBlock)))
    // Edits count files, as the turn's diff does: a write and then an edit to one file is one file.
    const editedPaths = new Set(
      [...buildEditCards(blocks).editCards.values()].flatMap((card) =>
        card.files.map((file) => file.path)
      )
    )
    const edits = clauses
      .filter((clause) => clause.category === 'fileChange')
      .map((clause) => (editedPaths.size > 0 ? { ...clause, count: editedPaths.size } : clause))
    summaries.set(turnKey, {
      clauses: [...edits, ...clauses.filter((clause) => clause.category !== 'fileChange')],
      failed: nativeChatToolRunOutcome(blocks, { activeTurnIsWorking: false }).failedCallCount
    })
  }
  return summaries
}

function clauseWords(category: NativeChatToolCategory, count: number, t: Translate): string {
  const value = { value0: count }
  const one = count === 1
  switch (category) {
    case 'fileChange':
      return one
        ? t('chat.turnSummary.fileEdited', '1 file edited')
        : t('chat.turnSummary.filesEdited', '{{value0}} files edited', value)
    case 'read':
      return one
        ? t('chat.turnSummary.fileRead', '1 file read')
        : t('chat.turnSummary.filesRead', '{{value0}} files read', value)
    case 'search':
      return one
        ? t('chat.turnSummary.search', '1 search')
        : t('chat.turnSummary.searches', '{{value0}} searches', value)
    case 'listFiles':
      return one
        ? t('chat.turnSummary.folderListed', '1 folder listed')
        : t('chat.turnSummary.foldersListed', '{{value0}} folders listed', value)
    case 'unknown':
      return one
        ? t('chat.turnSummary.command', '1 command')
        : t('chat.turnSummary.commands', '{{value0}} commands', value)
    case 'webSearch':
      return one
        ? t('chat.turnSummary.webSearch', '1 web search')
        : t('chat.turnSummary.webSearches', '{{value0}} web searches', value)
    case 'browser':
      return one
        ? t('chat.turnSummary.browserStep', '1 browser step')
        : t('chat.turnSummary.browserSteps', '{{value0}} browser steps', value)
    case 'mcpToolCall':
      return one
        ? t('chat.turnSummary.integrationCall', '1 integration call')
        : t('chat.turnSummary.integrationCalls', '{{value0}} integration calls', value)
    case 'subAgentActivity':
      return one
        ? t('chat.turnSummary.agent', '1 agent')
        : t('chat.turnSummary.agents', '{{value0}} agents', value)
    case 'todoList':
      return t('chat.turnSummary.planUpdated', 'plan updated')
    case 'other':
      return one
        ? t('chat.turnSummary.tool', '1 tool')
        : t('chat.turnSummary.tools', '{{value0}} tools', value)
  }
}

/** "1 file edited · 4 commands", with any failures said apart ("· 1 failed") so they can stand out. */
export function mobileNativeChatTurnSummaryWords(
  summary: MobileNativeChatTurnSummary,
  t: Translate
): { failed: string | null; words: string } {
  return {
    failed:
      summary.failed > 0
        ? t('chat.turnSummary.failed', '{{value0}} failed', { value0: summary.failed })
        : null,
    words: summary.clauses.map(({ category, count }) => clauseWords(category, count, t)).join(' · ')
  }
}

/** Codex's spawn_agent returns at launch, so its children's answers live only in their reports. */
export function mobileNativeChatLaunchesDetachedAgents(message: NativeChatMessage): boolean {
  return message.blocks.some((block) => isToolCallBlock(block) && block.name === 'spawn_agent')
}
