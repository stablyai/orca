import { expect, it } from 'vitest'
import { formatContacts } from '../../cli/google/google-read-format'
import { splitAddresses } from '../../shared/google/email-address-list'
import { attendeeEmails } from './google-calendar-attendees'

it('reads one mailbox per argument, including quoted display names', () => {
  expect(attendeeEmails(['"Sam <Ops>" <SAM@example.org>'])).toEqual(['sam@example.org'])
  expect(attendeeEmails(splitAddresses('"Sales <office@x.com>" <"sam"@example.org>'))).toEqual([
    '"sam"@example.org'
  ])
  expect(() => attendeeEmails(['Sam <sam@example.org>, Lee <lee@example.org>'])).toThrow(
    'holds more than one email address'
  )
  expect(() => attendeeEmails(['sam@example.org, Lee <lee@example.org>'])).toThrow(
    'holds more than one email address'
  )
})

it('invites the actual mailboxes from a comma-separated Calendar flag', () => {
  const list = '"Ops <old@example.org>" <sam@example.org> (team), Lee <lee@example.org>'
  expect(attendeeEmails(splitAddresses(list))).toEqual(['sam@example.org', 'lee@example.org'])
  for (const entry of [
    'Sam <sam@example.org> Lee <lee@example.org>',
    '<sam@example.org><lee@example.org>',
    'O"Brien <sam@example.org> <lee@example.org>',
    'Sam <sam@example.org> lee@example.org',
    'Sam <sam@example.org> "lee"@example.org',
    'Sam <sam@example.org> lee@example.org kim@example.org'
  ]) {
    expect(() => attendeeEmails(splitAddresses(entry))).toThrow('holds more than one email address')
  }
})

it('accepts every entry orca contacts find prints', () => {
  const people = [
    { name: 'Sam Lee', emails: ['sam@example.org'] },
    { name: 'sam@example.org', emails: ['sam@example.org'] },
    { name: 'Sam @ Ops', emails: ['ops@example.org'] },
    { name: 'Lee, Sam "JJ"', emails: ['lee@example.org'] },
    { name: 'O"Brien > Lee < Kim', emails: ['ob@example.org'] },
    { name: 'Sam (Ops', emails: ['so@example.org'] },
    { name: 'Kim', emails: ['kim@example.org', 'k@example.org'], title: 'CTO' }
  ]
  const lines = formatContacts({
    account: 'me@example.org',
    query: 'sam',
    people: people.map((person) => ({ ...person, source: 'contacts' as const })),
    skipped: []
  })
    .split('\n')
    .filter((line) => line.includes('@example.org>'))
  expect(lines).toHaveLength(people.length)
  const kim = lines.pop() ?? ''
  expect(lines.map((line) => attendeeEmails([line]))).toEqual(
    people.slice(0, -1).map((person) => person.emails)
  )
  expect(attendeeEmails(splitAddresses(kim))).toEqual(['kim@example.org', 'k@example.org'])
  expect(() => attendeeEmails([kim])).toThrow('holds more than one email address')
})
