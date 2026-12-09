import { expect, it } from 'vitest'
import { attendeeEmails } from './google-calendar-attendees'

it('reads one mailbox per argument, including quoted display names', () => {
  expect(attendeeEmails(['"Sam <Ops>" <SAM@example.org>'])).toEqual(['sam@example.org'])
  expect(() => attendeeEmails(['Sam <sam@example.org>, Lee <lee@example.org>'])).toThrow()
  expect(() => attendeeEmails(['sam@example.org, Lee <lee@example.org>'])).toThrow()
})
