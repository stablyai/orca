import { expect, it } from 'vitest'
import { harness } from './imessage-session.test-fixture'

const login = 'self@example.test'
const phone = '+14155550198'
const email = 'second@example.test'
const inactive = '+14155550197'
const aliases = {
  allAliases: [login, phone, email, inactive],
  selectedAliases: [login, 'tel:+1 (415) 555-0198', 'mailto:Second@example.test']
}

it.each([
  ['selected phone', login, phone],
  ['login email after a phone claim', phone, login],
  ['selected email', login, email],
  ['formatted phone', login, '+1 415-555-0198']
])('answers the verified owner once at the %s after restart', async (_, claim, destination) => {
  const h = await harness('phone', undefined, { aliases, claim })
  await h.reboot()
  h.writer
    .prepare('UPDATE message SET destination_caller_id=? WHERE ROWID=?')
    .run(destination, h.add('question', 0))
  await h.poll()
  expect(h.turns).toEqual(['question'])
  await h.complete()
  await h.poll()
  await h.poll()
  expect(h.replies).toEqual(['Done'])
})

it('ignores other destinations and accounts in the same chat as a selected phone', async () => {
  const h = await harness('phone', undefined, { aliases })
  const set = h.writer.prepare('UPDATE message SET destination_caller_id=?,account=? WHERE ROWID=?')
  set.run(inactive, login, h.add('disabled', 0))
  set.run('unowned@example.test', login, h.add('unknown', 0))
  set.run(phone, 'other@example.test', h.add('other account', 0))
  set.run(phone, login, h.add('mine', 0))
  await h.poll()
  expect(h.turns).toEqual(['mine'])
})
