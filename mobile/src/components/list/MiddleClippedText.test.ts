import { describe, expect, it, vi } from 'vitest'
import { middleClipSplit } from './MiddleClippedText'

vi.mock('react-native', () => ({
  StyleSheet: { create: (styles: unknown) => styles },
  Text: 'Text',
  View: 'View'
}))

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function splitParts(text: string): [string, string] {
  const parts = Array.from(graphemes.segment(text), (part) => part.segment)
  const split = middleClipSplit(text)
  return [parts.slice(0, split).join(''), parts.slice(split).join('')]
}

describe('middleClipSplit', () => {
  it('ignores trailing separators when keeping the final path segment in tail', () => {
    expect(splitParts('/home/user/project/api/')).toEqual(['/home/user/project', '/api/'])
    expect(splitParts('/home/user/longlonglonglonglonglonglongname/')).toEqual([
      '/home/user/longlonglonglonglongl',
      'onglongname/'
    ])
  })

  it('splits at grapheme cluster boundaries so flag emojis stay intact', () => {
    expect(splitParts('/🇺🇸')).toEqual(['/', '🇺🇸'])
  })
})
