// Lines of the waiting ask the owner skipped here: Send closes them unanswered (the agent reads them
// as skipped); until then a pick, the box's answer, or the folded line's Change takes the skip back.
import { useState } from 'react'
import { BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import { botHostTakes } from '../bot-host-capability'

export function useBotItemSkippedLines(
  bot: Bot,
  askId: string,
  lines: readonly number[],
  picks: readonly unknown[]
): {
  skipped: readonly number[]
  setSkipped: (index: number, on: boolean) => void
  /** A host that drops a send's skipped lines would leave them open: no Skip there. */
  canSkip: boolean
} {
  const [kept, setKept] = useState<{ askId: string; lines: readonly number[] }>({
    askId: '',
    lines: []
  })
  // A line answered meanwhile, or picked, is no longer skipped.
  const skipped =
    kept.askId === askId ? kept.lines.filter((index) => lines.includes(index) && !picks[index]) : []
  const setSkipped = (index: number, on: boolean): void =>
    setKept((previous) => {
      const was = previous.askId === askId ? previous.lines : []
      const rest = was.filter((at) => at !== index)
      return !on && rest.length === was.length
        ? previous
        : { askId, lines: on ? [...rest, index] : rest }
    })
  return {
    skipped,
    setSkipped,
    canSkip: botHostTakes(bot, BOTS_ITEM_COMMENT_SKIPPED_RUNTIME_CAPABILITY)
  }
}
