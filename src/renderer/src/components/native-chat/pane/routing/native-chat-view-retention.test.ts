import { describe, expect, it } from 'vitest'
import { chatViewRetention } from './native-chat-view-retention'

const retained = (ids: readonly string[]): string[] =>
  chatViewRetention.retainedAmong(new Set(ids)).split('\n').filter(Boolean)

describe('chatViewRetention', () => {
  it('keeps every visited chat mounted until its tab closes', () => {
    const ids = Array.from({ length: 50 }, (_, index) => `tab-${String(index).padStart(2, '0')}`)
    for (const id of ids) {
      chatViewRetention.show('layer-a', [id])
    }
    chatViewRetention.show('layer-a', [])
    expect(retained(ids)).toEqual(ids)

    chatViewRetention.forget(new Set(ids.slice(1)))
    expect(retained(ids)).toEqual(['tab-00'])
    chatViewRetention.forget(new Set(['tab-00']))
    expect(retained(ids)).toEqual([])
  })
})
