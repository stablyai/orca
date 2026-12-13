import { describe, expect, it } from 'vitest'
import type { FileDiffMetadata } from '@pierre/diffs'
import { nativeChatEditFileDiff } from './native-chat-edit-file-diff'
import {
  finalizeEditFile,
  type NativeChatEditLine
} from '../../../../../../shared/native-chat/tools/native-chat-edit-model'

/** The rows the library draws in unified order, read back from its hunks. */
function drawnRows(diff: FileDiffMetadata): string[] {
  const rows: string[] = []
  for (const [index, hunk] of diff.hunks.entries()) {
    if (index > 0) {
      rows.push(hunk.collapsedBefore > 0 ? 'gap' : 'joined')
    }
    let oldNo = hunk.deletionStart
    let newNo = hunk.additionStart
    for (const part of hunk.hunkContent) {
      if (part.type === 'context') {
        for (let i = 0; i < part.lines; i++) {
          const text = diff.additionLines[part.additionLineIndex + i]!.replace(/\n$/, '')
          rows.push(`context ${oldNo++}/${newNo++} ${text}`)
        }
        continue
      }
      for (let i = 0; i < part.deletions; i++) {
        const text = diff.deletionLines[part.deletionLineIndex + i]!.replace(/\n$/, '')
        rows.push(`del ${oldNo++}/- ${text}`)
      }
      for (let i = 0; i < part.additions; i++) {
        const text = diff.additionLines[part.additionLineIndex + i]!.replace(/\n$/, '')
        rows.push(`add -/${newNo++} ${text}`)
      }
    }
  }
  return rows
}

const row = (
  kind: NativeChatEditLine['kind'],
  text: string,
  oldLineNumber: number | null = null,
  newLineNumber: number | null = null
): NativeChatEditLine => ({ kind, text, oldLineNumber, newLineNumber })

describe('nativeChatEditFileDiff', () => {
  it('keeps every row, its order, its file position and each region break', () => {
    const file = finalizeEditFile({
      path: 'src/a.ts',
      oldPath: null,
      changeKind: 'edited',
      lineNumbersKnown: true,
      lines: [
        row('add', '// header added at the top', null, 1),
        row('context', 'const a = 1', 1, 2),
        row('del', '--- not a file header', 2, null),
        row('add', '+++ not one either', null, 3),
        row('gap', ''),
        row('context', '@@ text that looks like a hunk', 40, 41),
        row('del', '\\ No newline at end of file', 41, null),
        row('gap', ''),
        row('del', 'removed further down', 60, null)
      ]
    })
    const converted = nativeChatEditFileDiff(file)!
    expect(converted.showLineNumbers).toBe(true)
    expect(drawnRows(converted.diff)).toEqual([
      'add -/1 // header added at the top',
      'context 1/2 const a = 1',
      'del 2/- --- not a file header',
      'add -/3 +++ not one either',
      'gap',
      'context 40/41 @@ text that looks like a hunk',
      'del 41/- \\ No newline at end of file',
      'gap',
      'del 60/- removed further down'
    ])
  })

  it('hides positions it cannot place but still breaks between regions', () => {
    const file = finalizeEditFile({
      path: 'src/b.py',
      oldPath: null,
      changeKind: 'edited',
      lineNumbersKnown: false,
      lines: [row('del', 'x = 1'), row('add', 'x = 2'), row('gap', ''), row('add', 'y = 3')]
    })
    const converted = nativeChatEditFileDiff(file)!
    expect(converted.showLineNumbers).toBe(false)
    expect(drawnRows(converted.diff).map((drawn) => drawn.replace(/ \S+\/\S+ /, ' '))).toEqual([
      'del x = 1',
      'add x = 2',
      'gap',
      'add y = 3'
    ])
  })
})
