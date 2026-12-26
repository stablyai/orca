import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'

export type CloudWorkerResult = { outcome: 'done' | 'failed' | 'question'; report: string }

const RESULT_LINE = /^[\s*_`#>]*RESULT:\s*(done|failed|question)[\s*_`.]*$/i

/** The last message that names a result. A turn that never names one is no report: cloud text is
 *  not guessed at. */
export function readCloudWorkerResult(
  items: readonly AgentJournalRenderItem[]
): CloudWorkerResult | null {
  for (const { body } of items.toReversed()) {
    if (body?.kind !== 'message' || body.role !== 'assistant') {
      continue
    }
    const lines = body.blocks
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('\n')
      .split('\n')
    const at = lines.findLastIndex((line) => RESULT_LINE.test(line))
    const outcome = at !== -1 ? RESULT_LINE.exec(lines[at]!)?.[1]?.toLowerCase() : undefined
    if (outcome === 'done' || outcome === 'failed' || outcome === 'question') {
      const below = lines
        .slice(at + 1)
        .join('\n')
        .trim()
      return { outcome, report: below || lines.slice(0, at).join('\n').trim() }
    }
  }
  return null
}
