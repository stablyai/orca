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

it('refuses a legacy row whose address could have been clipped to another mailbox', () => {
  const prefix =
    'notifications-for-enterprise-customers-in-north-america@regional-operations-groups.international-project-team.example.'
  for (const suffix of ['c', 'co']) {
    expect(() => attendeeEmails([`Support <${prefix}${suffix}> · contacts`])).toThrow()
  }
  expect(attendeeEmails([`<${prefix}com> (Support · contacts)`])).toEqual([`${prefix}com`])
})

it.each([
  'Sam <sam@example.org> Lee <lee@example.org>',
  'Sam <sam@example.org> lee@example.org',
  'alice@example.org Bob <bob@example.org> · contacts',
  'Sam <sam@example.org> · contacts, lee@example.org · contacts',
  'Sam <sam@example.org> · Lead <lee@example.org> · contacts',
  'Sam <sam@example.org>, <lee@example.org> · contacts'
])('rejects an ambiguous recipient: %s', (row) => {
  expect(() => attendeeEmails([row])).toThrow()
})
