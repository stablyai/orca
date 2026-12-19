import { describe, expect, it } from 'vitest'
import { clearDraftIfUnchanged, deleteDraftIfUnchanged } from './task-draft-rows'

describe('deleteDraftIfUnchanged', () => {
  it('removes the draft when it still matches the sent trimmed text', () => {
    const current = { 'a.ts:10': '  looks good  ', 'b.ts:2': 'other draft' }
    expect(deleteDraftIfUnchanged(current, 'a.ts:10', 'looks good')).toEqual({
      'b.ts:2': 'other draft'
    })
  })

  it('keeps the draft untouched when newer text was typed while sending', () => {
    const current = { 'a.ts:10': 'looks good, actually wait', 'b.ts:2': 'other draft' }
    expect(deleteDraftIfUnchanged(current, 'a.ts:10', 'looks good')).toBe(current)
  })

  it('returns the same object when the key is already absent', () => {
    const current = { 'b.ts:2': 'other draft' }
    expect(deleteDraftIfUnchanged(current, 'a.ts:10', 'looks good')).toBe(current)
  })
})

describe('clearDraftIfUnchanged', () => {
  it('clears the draft when it still matches the sent trimmed text', () => {
    expect(clearDraftIfUnchanged('  alice, bob  ', 'alice, bob')).toBe('')
  })

  it('keeps newer draft text typed while sending', () => {
    expect(clearDraftIfUnchanged('alice, bob, carol', 'alice, bob')).toBe('alice, bob, carol')
  })
})
