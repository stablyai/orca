import { describe, expect, it } from 'vitest'
import {
  linkOf,
  recordDraft,
  replaceMapEntries,
  replaceRecordEntries
} from './keyed-record-transitions'

describe('keyed record transitions', () => {
  it('keeps __proto__ as an own data property without changing the prototype', () => {
    const value = { polluted: true }
    const next = replaceRecordEntries({}, [['__proto__', value]])
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype)
    expect(Object.hasOwn(next, '__proto__')).toBe(true)
    expect(next['__proto__']).toBe(value)
    expect('polluted' in next).toBe(false)
    const link = linkOf(next)
    expect(link && 'keys' in link ? [...link.keys] : null).toEqual(['__proto__'])
  })

  it('keeps __proto__ as an own data property through a record draft', () => {
    const value = { polluted: true }
    const draft = recordDraft<unknown>({})
    draft.set('__proto__', value)
    const next = draft.finish()
    expect(Object.getPrototypeOf(next)).toBe(Object.prototype)
    expect(Object.hasOwn(next, '__proto__')).toBe(true)
    expect(next['__proto__']).toBe(value)
    expect('polluted' in next).toBe(false)
  })

  it('treats deleting and re-adding a key in one record replacement as reordered', () => {
    const next = replaceRecordEntries({ a: 1, b: 2 }, [['a', null], ['a', 3]])
    expect(next).toEqual({ b: 2, a: 3 })
    expect(linkOf(next)).toEqual({ reason: 'reordered' })
  })

  it('treats deleting and re-adding a key in one map replacement as reordered', () => {
    const next = replaceMapEntries(new Map([['a', 1], ['b', 2]]), [['a', null], ['a', 3]])
    expect([...next]).toEqual([['b', 2], ['a', 3]])
    expect(linkOf(next)).toEqual({ reason: 'reordered' })
  })

  it('treats deleting and re-adding a key in a draft as reordered', () => {
    const draft = recordDraft({ a: 1, b: 2 })
    draft.delete('a')
    draft.set('a', 9)
    const next = draft.finish()
    expect(next).toEqual({ b: 2, a: 9 })
    expect(linkOf(next)).toEqual({ reason: 'reordered' })
  })

  it('reports exact addressed changes and leaves the previous record untouched', () => {
    const previous = { a: 1, b: 2 }
    const next = replaceRecordEntries(previous, [['a', 3], ['c', 4], ['b', null]])
    expect(previous).toEqual({ a: 1, b: 2 })
    expect(next).toEqual({ a: 3, c: 4 })
    const link = linkOf(next)
    expect(link && 'keys' in link ? [...link.keys].sort() : null).toEqual(['a', 'b', 'c'])
    expect(link && 'added' in link ? [...link.added] : null).toEqual(['c'])
    expect(link && 'deleted' in link ? [...link.deleted] : null).toEqual(['b'])
  })
})
