import { describe, expect, it } from 'vitest'
import { splitAddresses } from '../../shared/google/email-address-list'
import { attendeeEmails } from './google-calendar-attendees'

describe('attendeeEmails reads the real address', () => {
  it.each([
    ['sam@example.org', 'sam@example.org'],
    ['"Lee, Sam" <SAM@example.org>', 'sam@example.org'],
    ['"Sam <Ops>" <sam@example.org>', 'sam@example.org'],
    ['"Ops <old@example.org>" <sam@example.org> (team)', 'sam@example.org'],
    ['"boss@example.org" <eve@example.org>', 'eve@example.org'],
    ['sam@example.org (Sam)', 'sam@example.org'],
    ['sam@example.org <sam@example.org> · Other contacts', 'sam@example.org'],
    ['Sam Lee <sam@example.org> · Engineer @ Acme · contacts', 'sam@example.org'],
    ['O"Brien <ob@example.org>', 'ob@example.org'],
    ['Ann (she/her <ann@example.org>', 'ann@example.org'],
    ['<@relay.example.org:sam@example.org>', 'sam@example.org']
  ])('%s', (entry, email) => {
    expect(attendeeEmails([entry])).toEqual([email])
  })

  it('takes each mailbox of a comma-separated Calendar flag', () => {
    const list = '"Ops <old@example.org>" <sam@example.org> (team), Lee <lee@example.org>'
    expect(attendeeEmails(splitAddresses(list))).toEqual(['sam@example.org', 'lee@example.org'])
  })
})

describe('attendeeEmails refuses an entry naming several mailboxes', () => {
  it.each([
    'Sam <sam@example.org>, Lee <lee@example.org>',
    'sam@example.org, Lee <lee@example.org>',
    'Sam <sam@example.org> Lee <lee@example.org>',
    '<sam@example.org><lee@example.org>',
    'Sam <sam@example.org> lee@example.org',
    'Sam <sam@example.org> "lee"@example.org',
    'sam@example.org: lee@example.org',
    'sam@example.org:lee@example.org',
    '<sam@example.org:lee@example.org>',
    'O"Brien <sam@example.org> <lee@example.org>'
  ])('%s', (entry) => {
    expect(() => attendeeEmails([entry])).toThrow('holds more than one email address')
  })
})

describe('attendeeEmails refuses an entry without one readable address', () => {
  it.each(['Sam', 'Sam <sam@example.org'])('%s', (entry) => {
    expect(() => attendeeEmails([entry])).toThrow("isn't an email address")
  })
})
