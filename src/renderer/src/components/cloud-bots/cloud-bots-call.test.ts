import { describe, expect, it } from 'vitest'
import { cloudBotsFailureCopy } from './cloud-bots-call'

const t = (_key: string, fallback: string): string => fallback

describe('cloudBotsFailureCopy', () => {
  it('explains a follow-up sent to a task other than the published one', () => {
    const copy = cloudBotsFailureCopy(
      {
        code: 'invalid_request',
        reason: 'not_published_task',
        message: 'follow-ups continue the published task x',
        status: 400
      },
      t
    )
    expect(copy).toBe(
      'Changes go to the task with the open pull request. Reload to see the latest run.'
    )
  })

  it('keeps the server words for other invalid requests', () => {
    expect(
      cloudBotsFailureCopy({ code: 'invalid_request', message: 'bad body', status: 400 }, t)
    ).toBe('bad body')
  })

  it('says the workspace is taken over for both the C1 code and the older reason', () => {
    for (const failure of [
      { code: 'taken_over', status: 409 },
      { code: 'takeover_conflict', reason: 'taken_over', status: 409 }
    ] as const) {
      expect(cloudBotsFailureCopy({ ...failure, message: 'server words' }, t)).toBe(
        'Someone has taken over this workspace.'
      )
    }
  })
})
