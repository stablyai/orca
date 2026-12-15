import { describe, expect, it } from 'vitest'
import { markChangedWords, mobileDiffWordRanges } from './mobile-native-chat-diff-words'

describe('mobile diff word marks', () => {
  it('marks only the changed words and keeps every row text intact across syntax cuts', () => {
    const lines = [
      { kind: 'context', text: 'function f() {' },
      { kind: 'del', text: '  return retries(3)' },
      { kind: 'add', text: '  return retries(5)' },
      { kind: 'del', text: 'const a = 1' },
      { kind: 'add', text: 'export default {}' }
    ]
    const ranges = mobileDiffWordRanges(lines)
    // The rewritten last pair shares too little to mark word by word.
    expect([...ranges.keys()]).toEqual([1, 2])

    const segments = [
      { kind: 'keyword' as const, text: '  return' },
      { kind: 'plain' as const, text: ' retries(' },
      { kind: 'number' as const, text: '5)' }
    ]
    const marked = markChangedWords(segments, ranges.get(2))
    expect(marked.map((segment) => segment.text).join('')).toBe(lines[2]!.text)
    expect(marked.filter((segment) => segment.changed)).toEqual([
      { kind: 'number', text: '5', changed: true }
    ])
  })
})
