import { expect, it } from 'vitest'
import { createItemSessionLookup } from './item-session-lookup'
const pane = { worktreeId: 'workspace', paneKey: 'chat' }
it('refuses an earlier answer when a chat closes before confirmation', async () => {
  const replies = [pane, null]
  expect(
    await createItemSessionLookup().confirm(
      async () => replies.shift(),
      () => true
    )
  ).toBeNull()
})
it('discards the confirmation when a different action wins', async () => {
  const lookup = createItemSessionLookup()
  const pending = lookup.confirm(
    async () => pane,
    () => true
  )
  await Promise.resolve()
  lookup.cancel()
  expect(await pending).toBeUndefined()
})

it('rejects replacement between location replies even at the same address', async () => {
  const replies = [
    { ...pane, terminalHandle: 'a' },
    { ...pane, terminalHandle: 'b' }
  ]
  expect(
    await createItemSessionLookup().confirm(
      async () => replies.shift(),
      () => true
    )
  ).toBeNull()
})
