import { describe, expect, it } from 'vitest'
import { SendParams } from './send-params'

const message = { to: 'bot:QA', subject: 'Synthetic assignment', type: 'handoff' }

describe('case send flags', () => {
  it.each([
    [{ caseApproval: 'e2' }, '--approval requires --case'],
    [{ caseId: 'item-uid' }, '--case requires --action'],
    [{ actionId: 'assign', on: 'server' }, '--action is for a local bot'],
    [{ actionId: 'assign', onClient: 'desktop' }, '--action is for a local bot']
  ])('rejects %o with the applicable instruction', (flags, messageHint) => {
    const result = SendParams.safeParse({ ...message, ...flags })
    expect(result.error?.issues.map(({ message: text }) => text).join('\n')).toContain(messageHint)
  })
})
