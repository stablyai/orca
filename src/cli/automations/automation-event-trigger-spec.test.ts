import { describe, expect, it } from 'vitest'
import {
  formatAutomationEventTrigger,
  parseAutomationEventTrigger
} from './automation-event-trigger-spec'

describe('--on trigger specs', () => {
  it('reads an event with its filters', () => {
    expect(
      parseAutomationEventTrigger(
        'slack.mentioned in=C2,C1 contains="deploy \\"now\\"" subject=T:C:1'
      )
    ).toMatchObject({
      source: 'slack',
      event: 'mentioned',
      in: ['C1', 'C2'],
      textContains: 'deploy "now"',
      subject: 'T:C:1'
    })
  })

  it.each([
    [
      String.raw`"C:\Build Logs\deploy.txt"`,
      String.raw`C:\Build Logs\deploy.txt`,
      String.raw`"C:\\Build Logs\\deploy.txt"`
    ],
    [String.raw`"C:\Build Logs\\"`, 'C:\\Build Logs\\', String.raw`"C:\\Build Logs\\"`],
    [
      String.raw`"\\\\server\Build Logs"`,
      String.raw`\\server\Build Logs`,
      String.raw`"\\\\server\\Build Logs"`
    ],
    [String.raw`"ship it\!"`, 'ship it!', '"ship it!"']
  ])('round-trips backslashes in the quoted filter %s', (written, text, formatted) => {
    const trigger = parseAutomationEventTrigger(`slack.message contains=${written}`)
    expect(trigger).toMatchObject({ textContains: text })
    expect(formatAutomationEventTrigger(trigger)).toBe(`slack.message contains=${formatted}`)
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(trigger))).toEqual(trigger)
  })

  it('rejects unfinished or unseparated quoted filters instead of saving a different rule', () => {
    expect(() => parseAutomationEventTrigger('github.ci_failed contains="deploy')).toThrow(
      'needs a closing double quote'
    )
    expect(() =>
      parseAutomationEventTrigger('gmail.new_email subject="deploy"label=INBOX')
    ).toThrow('needs whitespace between filters')
  })

  it('formats a trigger back to the spec it was read from', () => {
    const trigger = parseAutomationEventTrigger('slack.message subject=T:C:1 contains="a b"')
    expect(formatAutomationEventTrigger(trigger)).toBe('slack.message contains="a b" subject=T:C:1')
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(trigger))).toEqual(trigger)
    const spaced = parseAutomationEventTrigger(
      'linear.issue_created in="Core Platform,Mobile Apps"'
    )
    expect(formatAutomationEventTrigger(spaced)).toBe(
      'linear.issue_created in="Core Platform,Mobile Apps"'
    )
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(spaced))).toEqual(spaced)
  })

  it('keeps one id for the same rule however it is written', () => {
    const a = parseAutomationEventTrigger('slack.message in=C1,C2')
    const b = parseAutomationEventTrigger('  slack.message   in=C2,C1,C2 ')
    expect(a.id).toMatch(/^on-[0-9a-f]{16}$/)
    expect(b.id).toBe(a.id)
    expect(parseAutomationEventTrigger('slack.message in=C1').id).not.toBe(a.id)
  })

  it.each([
    ['', '--on needs an event'],
    ['slack', 'Unknown event "slack"'],
    ['slack.pinged', 'Unknown event "slack.pinged"'],
    ['slack.message in=C1,', 'needs in= to list places'],
    ['slack.mentioned.extra', 'Unknown event'],
    ['slack.mentioned on=mine', 'on=mine is for slack.reaction only'],
    ['slack.reaction on=yours', 'on=mine is for slack.reaction only'],
    ['slack.mentioned from=,', 'needs from= to list people'],
    ['slack.mentioned who=me', 'Unknown filter "who=me"'],
    ['slack.mentioned deploy', 'Unknown filter "deploy"'],
    ['slack.mentioned in=C1 in=C2', 'needs one value for in='],
    ['slack.mentioned contains=', 'needs one value for contains='],
    ['slack.message subject="   "', 'needs one value for subject='],
    ['gmail.new_email from=,', 'needs from= to list addresses or domains'],
    ['gmail.new_email to=,', 'needs to= to list addresses'],
    ['gmail.new_email from="Nora <nora@acme.com>"', 'needs from= to list addresses or domains'],
    ['gmail.new_email to=ops@acme.com,*@acme.com', 'needs to= to list addresses or domains'],
    ['webhook.call in=C0123', 'Unknown filter "in="'],
    ['webhook.call where="body.action ~ x"', 'where= takes "<path> <op> <value>"'],
    ['webhook.call where="body.draft exists false"', 'where="body.draft exists" takes no value'],
    ['webhook.call where="body.draft !exists true"', 'where="body.draft !exists" takes no value'],
    ['webhook.call pick=a pick=b', 'needs one value for pick=']
  ])('refuses %j', (spec, message) => {
    expect(() => parseAutomationEventTrigger(spec)).toThrow(message)
  })

  it('accepts exact addresses with quoted local parts or IPv4 literals while still rejecting display names and wildcards', () => {
    const quoted = parseAutomationEventTrigger('gmail.new_email to="\\"sam..ops\\"@acme.com"')
    expect(quoted).toMatchObject({ source: 'gmail', event: 'new_email', to: ['"sam..ops"@acme.com'] })
    const ipv4 = parseAutomationEventTrigger('gmail.new_email to=sam@[127.0.0.1]')
    expect(ipv4).toMatchObject({ source: 'gmail', event: 'new_email', to: ['sam@[127.0.0.1]'] })
  })

  it('takes from= people as written and on=mine, keeping the id of a rule without them', () => {
    const plain = parseAutomationEventTrigger('slack.reaction in=C1')
    const narrowed = parseAutomationEventTrigger('slack.reaction in=C1 from=@sam,@dana on=mine')
    expect(narrowed).toMatchObject({ from: ['@dana', '@sam'], onOwnerMessage: true })
    expect(narrowed.id).not.toBe(plain.id)
    expect(parseAutomationEventTrigger(formatAutomationEventTrigger(narrowed))).toEqual(narrowed)
    expect(plain.id).toBe(parseAutomationEventTrigger('slack.reaction in=C1').id)
  })
})
