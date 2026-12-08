import { describe, expect, it } from 'vitest'
import { getCompiledSchema } from '../../../../../schema-validation/zod-schema-compilation'
import { SendParams } from './send-params'

describe('SendParams worker_done body', () => {
  // `--body "$(cat missing-file)"` expands to ''; '' must reach the check, and '   ' needs the trim.
  it.each(['', '   '])('refuses a blank worker_done body (%j)', (body) => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      subject: 'Done',
      type: 'worker_done',
      body
    })
    expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['body']])
  })
})

describe('SendParams forQuestion', () => {
  it.each(['', '   '])('refuses an empty or blank forQuestion (%j)', (forQuestion) => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'dispatch:ctx_1',
      subject: 'Follow up',
      forQuestion
    })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues).toMatchObject([
      { path: ['forQuestion'], message: '--for needs a message id.' }
    ])
  })

  it('keeps the no-link path when forQuestion is omitted', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'dispatch:ctx_1',
      subject: 'Follow up'
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.forQuestion).toBeUndefined()
  })

  it('accepts single and repeatable forQuestion on bot --chat sends and rejects multiple on dispatch sends', () => {
    const single = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Docs',
      chat: 'new',
      type: 'handoff',
      subject: 'Forward one',
      forQuestion: 'msg_q1'
    })
    expect(single.success).toBe(true)
    expect(single.data?.forQuestion).toBe('msg_q1')

    const multi = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Docs',
      chat: 'new',
      type: 'handoff',
      subject: 'Forward two',
      forQuestion: ['msg_q1', 'msg_q2']
    })
    expect(multi.success).toBe(true)
    expect(multi.data?.forQuestion).toEqual(['msg_q1', 'msg_q2'])

    const multiDispatch = getCompiledSchema(SendParams).safeParse({
      to: 'dispatch:ctx_1',
      subject: 'Too many',
      forQuestion: ['msg_q1', 'msg_q2']
    })
    expect(multiDispatch.success).toBe(false)
    expect(multiDispatch.error?.issues).toMatchObject([
      { path: ['forQuestion'], message: '--to dispatch:<id> accepts only one --for <message_id>.' }
    ])
  })
})
