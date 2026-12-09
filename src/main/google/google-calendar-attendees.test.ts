import { expect, it } from 'vitest'
import { splitAddresses } from '../../shared/google/email-address-list'
import { attendeeEmails } from './google-calendar-attendees'

it('reads one mailbox per argument, including quoted display names', () => {
  expect(attendeeEmails(['"Sam <Ops>" <SAM@example.org>'])).toEqual(['sam@example.org'])
  expect(() => attendeeEmails(['Sam <sam@example.org>, Lee <lee@example.org>'])).toThrow()
  expect(() => attendeeEmails(['sam@example.org, Lee <lee@example.org>'])).toThrow()
})

it('invites the actual mailboxes from a comma-separated Calendar flag', () => {
  const list = '"Ops <old@example.org>" <sam@example.org> (team), Lee <lee@example.org>'
  expect(attendeeEmails(splitAddresses(list))).toEqual(['sam@example.org', 'lee@example.org'])
  expect(() =>
    attendeeEmails(splitAddresses('Sam <sam@example.org> Lee <lee@example.org>'))
  ).toThrow()
})
