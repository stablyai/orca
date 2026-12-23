import { expect, it } from 'vitest'
import { selectOwnedMail } from '../runtime/orchestration/structured-mail-owner-narrowing'
import { room, setup } from './bot-group-recovery.test-fixture'
import { botMailOwner } from './bot-group-runtime'

it.each([49, 50, 120])('delivers a room worker report behind %i held ones', (heldCount) => {
  const { db, groups, store, append } = setup()
  const group = room()
  const sessionId = group.members[0].sessionId
  append(group, 'op-1')
  store.bindWorker('ctx_bound', 'op-1')
  const mailboxHandle = 'run:release'
  const report = (dispatchId: string) =>
    db.insertMessage({ from: `dispatch:${dispatchId}`, to: mailboxHandle, subject: 'Done' }).id
  const held = Array.from({ length: heldCount }, () => report('ctx_unbound'))
  const wanted = report('ctx_bound')

  const offered = selectOwnedMail(
    { host: botMailOwner(groups.runtime), getMessageWaiters: () => undefined },
    { db, sessionId, mailboxHandle, offerable: () => true, reservedTypes: undefined }
  )

  expect(offered.map(({ id }) => id)).toEqual([wanted])
  expect(db.getUndeliveredUnreadMessages(mailboxHandle).map(({ id }) => id)).toEqual([
    ...held,
    wanted
  ])
})
