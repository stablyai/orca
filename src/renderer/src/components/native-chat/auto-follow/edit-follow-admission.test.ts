import { expect, it } from 'vitest'
import { createEditFollowAdmission, latestConfirmedEdit } from './edit-follow-admission'

const exists = async () => true

it('rejects both pending and replayed edits after a pause and clock rollback', async () => {
  let latest = 0
  const follow = createEditFollowAdmission('session', async () => latest)
  const first = { completedAt: 110, order: 1 }
  expect(await follow.admit(first, exists)).toBeNull()
  follow.arm()
  latest = 1
  const started = Promise.withResolvers<void>()
  const file = Promise.withResolvers<boolean>()
  const pending = follow.admit(first, () => {
    started.resolve()
    return file.promise
  })
  await started.promise
  follow.pause()
  follow.arm()
  file.resolve(true)
  expect(await pending).toBeNull()
  expect(await follow.admit(first, exists)).toBeNull()
  latest = 2
  const next = await follow.admit({ completedAt: 95, order: 2 }, exists)
  expect(next?.()).toBe(true)
  follow.pause()
  follow.arm()
  expect(next?.()).toBe(false)
})

it('rejects a paused batch first delivered after resume, even with a future wall time', async () => {
  let reserved = 0
  let latest = 0
  const follow = createEditFollowAdmission('session', async (id) => (id ? latest : reserved))
  follow.arm()
  follow.pause()
  reserved = 2
  follow.arm()
  latest = 2
  expect(await follow.admit({ completedAt: 120, order: 2 }, exists)).toBeNull()
  reserved = 4
  latest = 3
  expect((await follow.admit({ completedAt: 91, order: 3 }, exists))?.()).toBe(true)
})

it('rechecks the latest confirmation after path verification before the next batch arrives', async () => {
  let latest = 0
  const follow = createEditFollowAdmission('session', async () => latest)
  follow.arm()
  latest = 2
  const stale = await follow.admit({ completedAt: 100, order: 1 }, async () => {
    throw new Error('Already superseded edits must not probe the filesystem')
  })
  expect(stale).toBeNull()
  const pending = await follow.admit({ completedAt: 110, order: 2 }, async () => {
    latest = 3
    return true
  })
  expect(pending).toBeNull()
})

it('follows completion order when the earlier journal row finishes last', async () => {
  let order = 0
  const follow = createEditFollowAdmission('session', async () => order)
  follow.arm()
  const patch = { head: '@@ -1 +1 @@\n-a\n+b', byteLength: 18, digest: 'fixture', truncated: false }
  const row = (itemId: string, sequence: number) => ({
    itemId,
    sequence,
    revision: 2,
    observedAt: 90,
    body: { kind: 'diff' as const, path: `/fixture/${itemId}.txt`, patch },
    editFollowReceipt: { completedAt: 110, order: ++order }
  })
  const second = row('second-started', 11)
  const pending = await follow.admit(second.editFollowReceipt, exists)
  expect(pending?.()).toBe(true)
  const latest = latestConfirmedEdit([row('first-started', 10), second])!
  expect(latest.itemId).toBe('first-started')
  const update = await follow.admit(latest.editFollowReceipt, exists)
  expect(update?.()).toBe(true)
  expect(pending?.()).toBe(false)
  expect(await follow.admit(latest.editFollowReceipt, exists)).toBeNull()
})
