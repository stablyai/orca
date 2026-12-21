import { Extension } from '@tiptap/core'
import { createProseDirectionPlugin } from '@/lib/tiptap/prose-direction-plugin'

// Why: a linear scan; matching each opener with a regex re-scans the rest of the line per run length.
function withoutInlineCode(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      // Why: a backslash escapes only an opening backtick; inside a span it is literal, so closers keep their full run.
      const runs = [...line.matchAll(/`+/g)].map((m) => {
        let start = m.index
        while (start > 0 && line[start - 1] === '\\') {
          start--
        }
        const escaped = (m.index - start) % 2 === 1
        return {
          at: m.index,
          len: m[0].length,
          openAt: m.index + (escaped ? 1 : 0),
          openLen: m[0].length - (escaped ? 1 : 0)
        }
      })
      if (runs.length < 2) {
        return line
      }
      const byLength = new Map<number, number[]>()
      runs.forEach((run, i) => {
        const list = byLength.get(run.len)
        if (list) {
          list.push(i)
        } else {
          byLength.set(run.len, [i])
        }
      })
      const cursor = new Map<number, number>()
      let out = ''
      let from = 0
      let i = 0
      while (i < runs.length) {
        const run = runs[i]
        const same = run.openLen > 0 ? byLength.get(run.openLen) : undefined
        let k = same ? (cursor.get(run.openLen) ?? 0) : 0
        while (same && same[k] <= i) {
          k++
        }
        if (same) {
          cursor.set(run.openLen, k)
        }
        if (!same || k >= same.length) {
          i++
          continue
        }
        const close = runs[same[k]]
        // Why: the space keeps a word boundary so text around the removed span cannot fuse into one token.
        out += `${line.slice(from, run.openAt)} `
        from = close.at + close.len
        while (i < runs.length && runs[i].at < from) {
          i++
        }
      }
      return out + line.slice(from)
    })
    .join('\n')
}

export const NativeChatPromptProseDirection = Extension.create({
  name: 'nativeChatPromptProseDirection',
  addProseMirrorPlugins() {
    return [
      createProseDirectionPlugin({
        blockTypes: new Set(['paragraph']),
        attribute: 'data-native-chat-prose-direction',
        // Why: inline code is literal, so its words never decide the paragraph's direction.
        readText: (node) => withoutInlineCode(node.textContent)
      })
    ]
  }
})
