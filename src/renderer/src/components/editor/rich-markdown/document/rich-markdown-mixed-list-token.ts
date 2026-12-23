import type { MarkdownToken } from '@tiptap/core'
import { isTaskItem } from '@tiptap/markdown'

/** The editor parses a list that mixes bullets and tasks into one node per run of items. */
export function splitMixedListToken(token: MarkdownToken): MarkdownToken[] {
  const runs: { type: string; raw: string; isTask: boolean }[] = []
  for (const item of token.type === 'list' ? (token.items ?? []) : []) {
    const { isTask } = isTaskItem(item)
    const run = runs.at(-1)
    if (run?.isTask === isTask) {
      run.raw += item.raw ?? ''
    } else {
      runs.push({ type: 'list', raw: item.raw ?? '', isTask })
    }
  }
  return runs.length > 1 ? runs : [token]
}
