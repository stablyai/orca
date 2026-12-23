import { describe, expect, it } from 'vitest'
import { isGroupAddress, resolveGroupAddress } from './group-addressing'
import { parseTopicGroupAddress, parseTopicList } from './topic-protocol'

describe('orchestration topic protocol', () => {
  it('parses and deduplicates explicit topic lists', () => {
    expect(parseTopicList('["findings","review","findings"]')).toEqual(['findings', 'review'])
  })

  it('accepts an empty topic list', () => {
    expect(parseTopicList('[]')).toEqual([])
  })

  it.each([
    '[""]',
    '["BadCase"]',
    '["has space"]',
    '["*"]',
    '[".leading"]',
    '["_leading"]',
    '["-leading"]',
    '["/leading"]',
    'not-json',
    '{}'
  ])('rejects invalid topic declaration %s', (value) => {
    expect(() => parseTopicList(value)).toThrow(/topic/i)
    try {
      parseTopicList(value)
    } catch (error) {
      expect(error).toMatchObject({ code: 'invalid_argument' })
    }
  })

  it('recognizes topic group addresses without changing topic identity', () => {
    expect(isGroupAddress('@topic:findings')).toBe(true)
    expect(parseTopicGroupAddress('@topic:findings')).toBe('findings')
    expect(parseTopicGroupAddress('@topic:review/v2')).toBe('review/v2')
    expect(parseTopicGroupAddress('@all')).toBeUndefined()
  })

  it.each(['@topic:', '@topic:BadCase', '@topic:.leading'])(
    'rejects malformed topic group address %s',
    (address) => {
      expect(() => parseTopicGroupAddress(address)).toThrow(
        /Start with a lowercase letter or digit/
      )
      try {
        parseTopicGroupAddress(address)
      } catch (error) {
        expect(error).toMatchObject({ code: 'invalid_argument' })
      }
    }
  )

  it('resolves @topic:<name> to the prefiltered candidates except the sender', () => {
    const candidates = [
      { handle: 'term_a', worktreeId: 'wt_1' },
      { handle: 'term_b', worktreeId: 'wt_1' },
      { handle: 'term_c', worktreeId: 'wt_1' }
    ]
    expect(resolveGroupAddress('@topic:findings', 'term_a', candidates, () => null)).toEqual([
      'term_b',
      'term_c'
    ])
  })
})
