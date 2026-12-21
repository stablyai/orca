import { expect, test } from 'vitest'
import {
  readBook,
  saveBook,
  selectItem,
  relevant,
  storageKey,
  recordCompactChoice,
  streak,
  type Item,
  type Note
} from './memory'

function work(id: string, project: string | null): Item {
  return {
    id,
    project,
    goal: id,
    stage: 'review',
    result: 'ok',
    next: 'ship',
    tasks: '',
    evidence: '',
    learning: false,
    choices: []
  }
}

test('workspace records survive reload with independent chat selections and reject stale edits', () => {
  const entries = new Map<string, string>()
  const storage = {
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => entries.set(k, v)
  }
  const key = storageKey('profile', 'me', 'host', 'root')
  const data = readBook(null)
  data.items.push(work('one', 'a'), work('two', 'a'))
  selectItem(data, 'A', 'one')
  selectItem(data, 'B', 'one')
  selectItem(data, 'A', 'two')
  saveBook(storage, key, null, data)
  const restored = readBook(storage.getItem(key))
  expect(restored.sessions.map((s) => s.current)).toEqual(['two', 'one'])
  expect(restored.items[0].next).toBe('ship')
  for (const other of [
    storageKey('other', 'me', 'host', 'root'),
    storageKey('profile', 'you', 'host', 'root'),
    storageKey('profile', 'me', 'remote', 'root'),
    storageKey('profile', 'me', 'host', 'other')
  ]) {
    expect(storage.getItem(other)).toBeNull()
  }
  expect(() => saveBook(storage, key, null, readBook(null))).toThrow()
  expect(() => readBook('{}')).toThrow()
})

test('temporary items never inherit another item or project', () => {
  const notes: Note[] = (['shared', 'project', 'item'] as const).map((scope) => ({
    scope,
    id: scope,
    owner: scope === 'item' ? 'one' : scope === 'project' ? 'a' : null,
    history: [],
    withdrawn: false
  }))
  expect(relevant(notes, work('two', 'a')).map((n) => n.id)).toEqual(['shared', 'project'])
  expect(relevant(notes, work('three', null)).map((n) => n.id)).toEqual(['shared'])
  expect(relevant(notes, work('four', 'b')).map((n) => n.id)).toEqual(['shared'])
})

test('compact summaries require ten distinct opt-in rounds and undo fences replay', () => {
  const a = work('one', 'a')
  recordCompactChoice(a, 'off', true)
  expect(a.choices).toEqual([])
  a.learning = true
  for (let i = 0; i < 10; i++) {
    recordCompactChoice(a, String(i), true)
    recordCompactChoice(a, String(i), true)
  }
  expect(streak(a)).toBe(10)
  a.choices[9].undone = true
  recordCompactChoice(a, '9', true)
  expect(streak(a)).toBe(9)
  recordCompactChoice(a, '10', false)
  expect(streak(a)).toBe(0)
})
