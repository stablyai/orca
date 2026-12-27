import { receivingAddresses } from '../../shared/imessage-address'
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

it('refuses malformed or unlisted aliases and retains prior addresses only for a failed read', () => {
  const previous = [phone]
  expect(receivingAddresses(login, undefined, previous)).toEqual([phone])
  for (const value of [
    { allAliases: [phone], selectedAliases: [phone] },
    { allAliases: [login], selectedAliases: [phone] },
    {
      allAliases: [login, '4155550198', 'bad', false],
      selectedAliases: ['4155550198', 'bad', false]
    },
    { allAliases: [login, phone], selectedAliases: phone },
    { allAliases: login, selectedAliases: [phone] }
  ]) {
    expect(receivingAddresses(login, value, previous)).toEqual([])
  }
})
