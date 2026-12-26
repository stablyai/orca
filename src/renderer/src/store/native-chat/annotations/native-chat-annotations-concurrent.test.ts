// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const anchor = { quote: 'selected words', messageId: 'reply', startOffset: 0 }
beforeEach(() => localStorage.clear())
afterEach(() => vi.restoreAllMocks())

async function contexts(scope: string) {
  vi.resetModules()
  const a = (await import('./native-chat-annotations-store')).getNativeChatAnnotationsStore(scope)
  vi.resetModules()
  const b = (await import('./native-chat-annotations-store')).getNativeChatAnnotationsStore(scope)
  return { a, b }
}

it('preserves additions from two contexts, even when writes interleave after both reads', async () => {
  const { a, b } = await contexts('concurrent-add')
  const write = localStorage.setItem.bind(localStorage)
  let interleaved = false
  vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (!interleaved && key.includes(':note:')) {
      interleaved = true
      b.add(anchor, 'B')
    }
    write(key, value)
  })
  a.add(anchor, 'A')
  vi.resetModules()
  const restored = (await import('./native-chat-annotations-store')).getNativeChatAnnotationsStore(
    'concurrent-add'
  )
  expect(
    restored
      .getSnapshot()
      .notes.map((note) => note.comment)
      .sort()
  ).toEqual(['A', 'B'])
})

it('keeps unrelated notes while another context edits, deletes or transfers its own notes', async () => {
  const { a, b } = await contexts('concurrent-edits')
  const first = a.add(anchor, 'A')
  const second = b.add(anchor, 'B')
  if (!first || !second) {
    throw new Error('Missing notes')
  }
  const transferred = a.getSnapshot().notes
  b.update(first.id, 'A edited elsewhere')
  b.add(anchor, 'new after transfer began')
  a.consume(transferred)
  a.remove(second.id)
  vi.resetModules()
  const restored = (await import('./native-chat-annotations-store')).getNativeChatAnnotationsStore(
    'concurrent-edits'
  )
  expect(restored.getSnapshot().notes.map((note) => note.comment)).toEqual([
    'A edited elsewhere',
    'new after transfer began'
  ])
})

it('notifies a subscribed view when another window changes or deletes notes', async () => {
  const { a, b } = await contexts('storage-events')
  const changed = vi.fn()
  const unsubscribe = a.subscribe(changed)
  const note = b.add(anchor, 'B')
  if (!note) {
    throw new Error('Missing note')
  }
  const key = `orca:native-chat-annotations:v2:storage-events:note:${note.id}`
  window.dispatchEvent(new StorageEvent('storage', { key }))
  expect(a.getSnapshot().notes).toEqual([note])
  expect(changed).toHaveBeenCalledOnce()
  const write = localStorage.setItem.bind(localStorage)
  let removedKey: string | null = null
  const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((writtenKey, value) => {
    removedKey = writtenKey
    write(writtenKey, value)
  })
  b.remove(note.id)
  spy.mockRestore()
  expect(removedKey).toContain(':consumed-note:')
  window.dispatchEvent(new StorageEvent('storage', { key: removedKey }))
  expect(changed).toHaveBeenCalledTimes(2)
  expect(a.getSnapshot().notes).toEqual([])
  unsubscribe()
})

it('does not replay failed note or editor edits over newer saved revisions from another context', async () => {
  const scope = 'failed-edit-conflict'
  const { a, b } = await contexts(scope)
  const note = a.add(anchor, 'Initial note')
  if (!note) {
    throw new Error('Missing note')
  }
  a.setEditor({ anchor, comment: 'Initial editor' })
  b.getSnapshot()
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('Full')
  })
  expect(a.update(note.id, 'Stale edit from A')).toBe(true)
  expect(a.setEditor({ anchor, comment: 'Stale editor from A' })).toBe(true)
  expect(a.getSnapshot().persistenceError).toBe('Full')
  blocked.mockRestore()

  expect(b.update(note.id, 'Newer saved note from B')).toBe(true)
  expect(b.setEditor({ anchor, comment: 'Newer saved editor from B' })).toBe(true)

  expect(a.retryPersistence()).toBe(false)
  expect(a.getSnapshot().persistenceError).toBe('Saved annotations changed in another window.')
  expect(a.getSnapshot().notes[0]?.comment).toBe('Stale edit from A')
  expect(a.getSnapshot().editor?.comment).toBe('Stale editor from A')

  vi.resetModules()
  const reloaded = (await import('./native-chat-annotations-store')).getNativeChatAnnotationsStore(
    scope
  )
  expect(reloaded.getSnapshot().notes[0]?.comment).toBe('Newer saved note from B')
  expect(reloaded.getSnapshot().editor?.comment).toBe('Newer saved editor from B')
})

it('still saves failed note and editor edits on retry when storage revisions are unchanged', async () => {
  const scope = 'failed-edit-unchanged'
  const { a } = await contexts(scope)
  const note = a.add(anchor, 'Initial note')
  if (!note) {
    throw new Error('Missing note')
  }
  a.setEditor({ anchor, comment: 'Initial editor' })
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('Full')
  })
  expect(a.update(note.id, 'Retried note from A')).toBe(true)
  expect(a.setEditor({ anchor, comment: 'Retried editor from A' })).toBe(true)
  blocked.mockRestore()
  expect(a.retryPersistence()).toBe(true)
  expect(a.getSnapshot().persistenceError).toBeUndefined()
  vi.resetModules()
  const reloaded = (await import('./native-chat-annotations-store')).getNativeChatAnnotationsStore(
    scope
  )
  expect(reloaded.getSnapshot().notes[0]?.comment).toBe('Retried note from A')
  expect(reloaded.getSnapshot().editor?.comment).toBe('Retried editor from A')
})

it('migrates legacy notes and unfinished editor before removing the old copy', async () => {
  const note = { ...anchor, id: 'legacy-note', comment: 'legacy', createdAt: 1 }
  const editor = { anchor, comment: 'unfinished' }
  const key = 'orca:native-chat-annotations:v1:migration'
  localStorage.setItem(key, JSON.stringify({ version: 1, notes: [note], editor }))
  const { a } = await contexts('migration')
  expect(a.getSnapshot()).toEqual({ notes: [note], editor })
  expect(localStorage.getItem(key)).toBeNull()
  expect(
    localStorage.getItem('orca:native-chat-annotations:v2:migration:legacy-note:legacy-note')
  ).toContain('legacy')
})

it('retains the legacy copy if migration cannot save every record', async () => {
  const note = { ...anchor, id: 'legacy-note', comment: 'legacy', createdAt: 1 }
  const key = 'orca:native-chat-annotations:v1:migration-failed'
  localStorage.setItem(key, JSON.stringify({ version: 1, notes: [note] }))
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('Full')
  })
  const { a } = await contexts('migration-failed')
  expect(a.getSnapshot().persistenceError).toBe('Full')
  expect(a.getSnapshot().notes).toEqual([note])
  expect(localStorage.getItem(key)).toContain('legacy')
  write.mockRestore()
  expect(a.retryPersistence()).toBe(true)
  expect(a.getSnapshot().notes).toEqual([note])
})

it('does not resurrect either losing sibling when deleting the winning note and editor', async () => {
  const { a, b } = await contexts('siblings')
  const note = a.add(anchor, 'Base')!
  a.setEditor({ anchor, comment: 'Base' })
  const write = localStorage.setItem.bind(localStorage)
  let writing = false
  const interleave = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (!writing) {
      writing = true
      if (key.includes(':note:')) {
        b.update(note.id, 'Sibling')
      } else if (key.includes(':editor:')) {
        b.setEditor({ anchor, comment: 'Sibling' })
      }
      writing = false
    }
    write(key, value)
  })
  a.update(note.id, 'Other')
  a.setEditor({ anchor, comment: 'Other' })
  interleave.mockRestore()
  expect(a.clear()).toBe(true)
  const restarted = await contexts('siblings')
  expect(restarted.a.getSnapshot()).toEqual({ notes: [] })
})
