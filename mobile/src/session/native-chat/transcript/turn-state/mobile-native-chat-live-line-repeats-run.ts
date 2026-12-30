import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatLiveLine } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-live-line'
import { splitNativeChatBlocks } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-fold'
import { nativeChatToolRunHeader } from '../../../../../../src/shared/native-chat/tools/native-chat-tool-run-header'

/** Whether the live line would name the step that the live tool run right above it already names
 *  ("Running a command" under "Running 2 commands"). It then says only how long the turn has run. */
export function mobileNativeChatLiveLineRepeatsRun(
  line: NativeChatLiveLine | null,
  facts: {
    rows: readonly NativeChatMessage[]
    /** The rows the list draws; the live line comes right after the last. */
    listMessages: readonly NativeChatMessage[]
    /** A listed reply of which nothing draws. */
    undrawn: (row: NativeChatMessage, at: number) => boolean
    /** The newest row that speaks or acts: its tool run is the live one while its turn works. */
    trailingRunIndex: number
    inLiveWorkingTurn: (index: number) => boolean
  }
): boolean {
  const { rows, listMessages, undrawn, trailingRunIndex, inLiveWorkingTurn } = facts
  const run = rows[trailingRunIndex]
  if (!line?.activityText || line.reasoning || !run || !inLiveWorkingTurn(trailingRunIndex)) {
    return false
  }
  if (listMessages.findLast((row, at) => !undrawn(row, at))?.id !== run.id) {
    return false
  }
  const header = nativeChatToolRunHeader(splitNativeChatBlocks(run.blocks).tools, {
    activeTurnIsWorking: true
  })
  return header.work.length > 0 && !header.askIsActive
}
