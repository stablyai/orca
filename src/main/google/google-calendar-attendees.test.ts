import { expect, it } from 'vitest'
import { attendeeEmails } from './google-calendar-attendees'

it('reads the mailbox outside a quoted name and ignores an address comment', () => {
  expect(attendeeEmails(['"Ops <old@example.org>" <Sam@example.org> (team)'])).toEqual([
    'sam@example.org'
  ])
})

it('keeps an unambiguous contact row printed by older clients', () => {
  expect(attendeeEmails(['Sam (Ops <sam@example.org> · Lead) · contacts'])).toEqual([
    'sam@example.org'
  ])
})

it.each([
  'Sam <sam@example.org> Lee <lee@example.org>',
  'Sam <sam@example.org> lee@example.org',
  'Sam <sam@example.org> · Lead <lee@example.org> · contacts',
  'Sam <sam@example.org>, <lee@example.org> · contacts'
])('rejects an ambiguous recipient: %s', (row) => {
  expect(() => attendeeEmails([row])).toThrow()
})
