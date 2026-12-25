import type { MarkdownToken } from '@tiptap/core'
import { isTaskItem } from '@tiptap/markdown'

/** The editor parses a list that mixes bullets and tasks into one node per run of items. */
export function splitMixedListToken(token: MarkdownToken): MarkdownToken[] {
  const runs: { type: string; raw: string; isTask: boolean }[] = []
  let itemsLength = 0
  for (const item of token.type === 'list' ? (token.items ?? []) : []) {
    const { isTask } = isTaskItem(item)
    const raw = item.raw ?? ''
    itemsLength += raw.length
    const run = runs.at(-1)
    if (run?.isTask === isTask) {
      run.raw += raw
    } else {
      runs.push({ type: 'list', raw, isTask })
    }
  }
  if (runs.length < 2) {
    return [token]
  }
  // Marked adds the line break after a list to the list, not to its last item.
  runs.at(-1)!.raw += (token.raw ?? '').slice(itemsLength)
  return runs
}
