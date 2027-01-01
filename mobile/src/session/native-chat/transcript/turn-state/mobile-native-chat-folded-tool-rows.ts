// A collapsed settled turn's line already counts the steps on the answer it keeps, so their run folds with the turn.
import { nativeChatAskRunBlocks } from '#shared/native-chat/input/questions/native-chat-ask-row'
import { isToolCallBlock, type NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatToolCategory } from '#shared/native-chat/tools/native-chat-tool-icon'
import { nativeChatToolRunOutcome } from '#shared/native-chat/tools/native-chat-tool-run-outcome'
import { nativeChatToolRunViewedImages } from '#shared/native-chat/tools/native-chat-tool-viewed-images'
import { nativeChatTurnFoldRow } from '#shared/native-chat/transcript/folding/native-chat-turn-fold'
import { nativeChatRowRendersProse } from '#shared/native-chat/transcript/folding/native-chat-trailing-run'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'

const foldsWithTurn = new WeakMap<NativeChatMessage, boolean>()

/** Plain finished steps only: asks, plans, viewed images, failures and work that outlives the turn stay drawn. */
function stepsFoldWithTurn(message: NativeChatMessage): boolean {
  if (message.role !== 'assistant' || message.agentStart) {
    return false
  }
  let folds = foldsWithTurn.get(message)
  if (folds === undefined) {
    const { tools } = deriveNativeChatRowContent(message.blocks)
    if (tools.length === 0) {
      folds = false
    } else {
      const { asks, work } = nativeChatAskRunBlocks(tools)
      folds =
        asks.length === 0 &&
        work.length > 0 &&
        !nativeChatTurnFoldRow(message, undefined, undefined).outlivesTurn &&
        !work.some(
          (block) =>
            isToolCallBlock(block) &&
            (block.mcpApp !== undefined ||
              nativeChatToolCategory(block.name, block.mcpIdentity, block.input) === 'todoList')
        ) &&
        nativeChatToolRunViewedImages(work).length === 0 &&
        nativeChatToolRunOutcome(work, { activeTurnIsWorking: false }).succeeded
    }
    foldsWithTurn.set(message, folds)
  }
  return folds
}

/** Whether a kept answer's own steps (or work run) fold into its collapsed turn's line. */
export function mobileNativeChatRowToolsFold(
  message: NativeChatMessage,
  workRun?: readonly NativeChatMessage[]
): boolean {
  if (message.role !== 'assistant' || message.agentStart) {
    return false
  }
  const stepsFold = workRun
    ? workRun.length > 0 && workRun.every(stepsFoldWithTurn)
    : stepsFoldWithTurn(message)
  return stepsFold && nativeChatRowRendersProse(message)
}
