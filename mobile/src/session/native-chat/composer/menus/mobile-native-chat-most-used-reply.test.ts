import { describe, expect, it } from 'vitest'
import { deriveComposerAutocomplete } from '../../../../../../src/shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { readMobileNativeChatMostUsedReply } from './mobile-native-chat-most-used-reply'

const COMMANDS = ['clear', 'compact', 'review'].map((name) => ({ name, description: '' }))
const USE = { key: 'command:review', count: 3, lastUsedAt: 1_000 }

function menuRows(reply: unknown): string[] {
  const read = readMobileNativeChatMostUsedReply(reply)
  const menu = deriveComposerAutocomplete(
    '/',
    1,
    COMMANDS,
    [],
    null,
    undefined,
    null,
    undefined,
    undefined,
    undefined,
    read ? { ...read, now: 1_000, workspaceId: null } : undefined
  )
  return menu.mode === 'slash' ? menu.items.map((item) => item.token) : []
}

// Parser break: a paired computer of another version must not empty or crash the phone's menu.
describe('a paired computer reply about most used commands', () => {
  it('leaves the menu as it is when the computer reports nothing', () => {
    for (const reply of [undefined, null, {}, { limit: 0, uses: [USE] }, { uses: [USE] }]) {
      expect(menuRows(reply)).toEqual(['/clear', '/compact', '/review'])
    }
  })

  it('leaves the menu as it is for wrong types, and still reads the entries that are fine', () => {
    for (const reply of [
      'on',
      { limit: '3', uses: [USE] },
      { limit: Number.NaN, uses: [USE] },
      { limit: 1.5, uses: [USE] },
      { limit: 3, uses: 'review' },
      { limit: 3, uses: [null, { ...USE, count: '3' }] }
    ]) {
      expect(menuRows(reply)).toEqual(['/clear', '/compact', '/review'])
    }
    expect(menuRows({ limit: 3, uses: [null, USE] })).toEqual(['/review', '/clear', '/compact'])
  })
})
