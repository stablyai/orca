import { describe, expect, it } from 'vitest'
import {
  formatAutomationEventTrigger,
  parseAutomationEventTrigger
} from '../automations/automation-event-trigger-spec'

describe('Feishu --on specs', () => {
  it('round-trips each event with its supported filters and a stable rule ID', () => {
    const specs = [
      'feishu.mentioned in=oc_testTwo,oc_testOne contains="review \\"this\\" \\\\ next" account=test-work',
      'feishu.direct_message from=ou_testSender',
      'feishu.message in=oc_testOne subject=omt_testThread from=ou_testTwo,ou_testOne'
    ]
    const rules = specs.map(parseAutomationEventTrigger)
    expect(rules).toMatchObject([
      {
        source: 'feishu',
        event: 'mentioned',
        in: ['oc_testOne', 'oc_testTwo'],
        textContains: 'review "this" \\ next',
        account: 'test-work'
      },
      { source: 'feishu', event: 'direct_message', from: ['ou_testSender'] },
      {
        source: 'feishu',
        event: 'message',
        in: ['oc_testOne'],
        subject: 'omt_testThread',
        from: ['ou_testOne', 'ou_testTwo']
      }
    ])
    expect(
      rules.map((rule) => parseAutomationEventTrigger(formatAutomationEventTrigger(rule)))
    ).toStrictEqual(rules)
  })

  it.each([
    ['feishu.message', 'requires at least one chat'],
    ['feishu.message in=oc_testOne,', 'Feishu chat IDs'],
    ['feishu.direct_message in=oc_testOne', 'in= applies only'],
    ['feishu.mentioned subject=omt_testThread', 'on feishu.message'],
    ['feishu.mentioned account=test account=other', 'one value for account='],
    ['feishu.message in=oc_testOne from=oc_testTwo', 'Feishu user open IDs']
  ])('rejects rules that would listen more broadly than written (%s)', (spec, message) => {
    expect(() => parseAutomationEventTrigger(spec)).toThrow(message)
  })
})
