// A collapsed settled turn's line already counts the steps on the answer it keeps, so their run folds with the turn.
import { nativeChatAskRunBlocks } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-row'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import {
  isToolCallBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { splitNativeChatBlocks } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { nativeChatToolCategory } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-icon'
import { nativeChatToolRunOutcome } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-outcome'
import { nativeChatToolRunViewedImages } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-viewed-images'
import { nativeChatTurnFoldRow } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatRowRendersProse } from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-trailing-run'

const NO_ROWS: ReadonlySet<number> = new Set()
const foldsWithTurn = new WeakMap<NativeChatMessage, boolean>()

/** Plain finished steps only: asks, plans, viewed images, failures and work that outlives the turn stay drawn. */
function stepsFoldWithTurn(message: NativeChatMessage): boolean {
  let folds = foldsWithTurn.get(message)
  if (folds === undefined) {
    const { asks, work } = nativeChatAskRunBlocks(splitNativeChatBlocks(message.blocks).tools)
    folds =
      message.role === 'assistant' &&
      !message.agentStart &&
      asks.length === 0 &&
      work.length > 0 &&
      !nativeChatTurnFoldRow(message, undefined, undefined).outlivesTurn &&
      !work.some(
        (block) =>
          isToolCallBlock(block) &&
          nativeChatToolCategory(block.name, block.mcpIdentity, block.input) === 'todoList'
      ) &&
      nativeChatToolRunViewedImages(work).length === 0 &&
      nativeChatToolRunOutcome(work, { activeTurnIsWorking: false }).succeeded
    foldsWithTurn.set(message, folds)
  }
  return folds
}

/** Kept rows of a collapsed, foldable, settled turn whose drawn line counts their steps; their ToolRun hides. */
export function mobileNativeChatFoldedToolRows(
  {
    rows,
    turnKeys,
    receipts,
    hidden,
    workRuns,
    turnLines,
    fold
  }: {
    rows: readonly NativeChatMessage[]
    turnKeys: readonly (string | undefined)[]
    receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null | undefined
    /** Folded, undrawn, quiet or joined into another row's run. */
    hidden: (index: number) => boolean
    workRuns: { heads: ReadonlyMap<number, readonly NativeChatMessage[]> }
    /** Rows that draw their turn's line, which keeps the steps one tap away. */
    turnLines: ReadonlyMap<number, unknown>
    fold: { foldableTurnKeys: ReadonlySet<string> }
  },
  settledTurnKeys: ReadonlySet<string>,
  expandedTurnKeys: ReadonlySet<string>
): ReadonlySet<number> {
  if (fold.foldableTurnKeys.size === 0 || turnLines.size === 0) {
    return NO_ROWS
  }
  const lineTurnKeys = new Set([...turnLines.keys()].flatMap((index) => turnKeys[index] ?? []))
  let folded: Set<number> | null = null
  for (let index = 0; index < rows.length; index += 1) {
    const turnKey = turnKeys[index]
    const row = rows[index]!
    if (
      turnKey === undefined ||
      !fold.foldableTurnKeys.has(turnKey) ||
      !lineTurnKeys.has(turnKey) ||
      !settledTurnKeys.has(turnKey) ||
      expandedTurnKeys.has(turnKey) ||
      hidden(index) ||
      receipts?.has(row.id) === true ||
      // Hiding the run must leave the answer's words.
      !nativeChatRowRendersProse(row)
    ) {
      continue
    }
    if ((workRuns.heads.get(index) ?? [row]).every(stepsFoldWithTurn)) {
      folded ??= new Set()
      folded.add(index)
    }
  }
  return folded ?? NO_ROWS
}
