import { expect, it } from 'vitest'
import {
  batchConversationTabTitles,
  retitleOpenTab,
  type RetitleOpenTab
} from './conversation-tab-title-batch'

it('publishes committed names from a failed restore without swallowing concurrent edits', async () => {
  const names = new Map([
    ['first', 'Automatic'],
    ['second', 'Second']
  ])
  const shown = new Map<string, string | undefined>()
  const project: RetitleOpenTab = (workspace, sessions) => {
    for (const id of typeof sessions === 'string' ? [sessions] : sessions) {
      shown.set(`${workspace}/${id}`, names.get(id))
    }
  }
  const gate = Promise.withResolvers<void>()
  const restore = batchConversationTabTitles(async () => {
    retitleOpenTab(project, 'a', 'first')
    await gate.promise
    retitleOpenTab(project, 'a', 'second')
    throw new Error('index write failed')
  })
  names.set('first', 'User edit')
  retitleOpenTab(project, 'b', 'first')
  expect(Object.fromEntries(shown)).toEqual({ 'b/first': 'User edit' })
  gate.resolve()
  await expect(restore).rejects.toThrow('index write failed')
  expect(Object.fromEntries(shown)).toEqual({
    'a/first': 'User edit',
    'a/second': 'Second',
    'b/first': 'User edit'
  })
})
