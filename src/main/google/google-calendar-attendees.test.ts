import { expect, it } from 'vitest'
import { splitAddresses } from '../../shared/google/email-address-list'
import { attendeeEmails } from './google-calendar-attendees'

it.each([
  [
    '"Ops <old@example.org>" <sam@example.org> (team), Lee <lee@example.org>',
    ['sam@example.org', 'lee@example.org']
  ],
  ['sam@example.org <Sam@example.org>', ['sam@example.org']],
  ['Sam Ops <sam@example.org> · Lead · contacts', ['sam@example.org']]
])('invites the real mailboxes of %s', (flag, emails) => {
  expect(attendeeEmails(splitAddresses(flag))).toEqual(emails)
})

it.each(['Sam <sam@example.org> Lee <lee@example.org>', 'Sam <sam@example.org> lee@example.org'])(
  'refuses to drop a mailbox from %s',
  (entry) => {
    expect(() => attendeeEmails([entry])).toThrow('more than one email address')
  }
)

it.each(['a@x.com:', 'a@x.com Team: b@x.com;'])(
  'rejects a bare address followed by a colon in %s',
  (entry) => {
    expect(() => attendeeEmails([entry])).toThrow("isn't an email address")
  }
)
