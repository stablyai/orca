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

it.each([`P:${phone}`, phone, `E:${email}`, email])(
  'verifies, resumes and replies when Messages records account %s',
  async (account) => {
    const h = await harness('phone', undefined, { aliases, claim: phone, account })
    await h.reboot()
    await h.manage('pause')
    await h.manage('resume')
    const set = h.writer.prepare(
      'UPDATE message SET account=?,destination_caller_id=? WHERE ROWID=?'
    )
    set.run(`P:${inactive}`, phone, h.add('disabled', 0))
    set.run(account, phone, h.add('mine', 0))
    await h.poll()
    expect(h.turns).toEqual(['mine'])
    await h.complete()
    await h.poll()
    expect(h.replies).toEqual(['Done'])
    h.writer.prepare('UPDATE chat SET account_login=?').run(`P:${inactive}`)
    h.add('wrong chat account', 0)
    await h.poll()
    expect(h.turns).toEqual(['mine'])
  }
)

it('keeps phone delivery through a failed read and honors a later deselection', async () => {
  const source: { aliases: unknown } = { aliases }
  const h = await harness('phone', undefined, source)
  await h.poll()
  const set = h.writer.prepare('UPDATE message SET destination_caller_id=? WHERE ROWID=?')
  source.aliases = undefined
  h.advance(60000)
  set.run(phone, h.add('during failure', 0))
  await h.poll()
  expect(h.turns).toEqual(['during failure'])
  source.aliases = { ...aliases, selectedAliases: [login] }
  h.advance(60000)
  set.run(phone, h.add('disabled', 0))
  h.add('login', 0)
  await h.poll()
  expect(h.turns).toEqual(['during failure', 'login'])
})

it('classifies unexpected preflight and account output without exposing it', async () => {
  const h = await harness()
  for (const outputs of [['bad output'], ['null'], ['{"permission":0}', 'bad output']]) {
    h.scriptOutput(...outputs)
    h.advance(60000)
    await expect(h.poll()).rejects.toThrow('IMESSAGE_CHECK_FAILED')
  }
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

it('drops aliases when a second account is connected', async () => {
  const h = await harness('phone', undefined, { aliases })
  const { accountId, address } = h.reader.target
  const set = h.writer.prepare('UPDATE message SET account=?,destination_caller_id=? WHERE ROWID=?')
  set.run(`P:${phone}`, phone, h.add('before', 0))
  await h.poll()
  expect(h.turns).toEqual(['before'])
  h.scriptOutput(
    JSON.stringify({ permission: 0, aliases }),
    JSON.stringify([
      [accountId, address],
      ['other-id', 'other@example.test']
    ])
  )
  h.advance(60000)
  set.run(`P:${phone}`, phone, h.add('ambiguous', 0))
  await h.poll()
  expect(h.turns).toEqual(['before'])
})
