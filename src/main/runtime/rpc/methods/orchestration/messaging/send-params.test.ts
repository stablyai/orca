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
})

describe('SendParams on compatibility', () => {
  it('normalizes empty on to absent for a non-automation sender', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'dispatch:ctx_1',
      subject: 'Follow up',
      forQuestion: 'msg_1',
      on: '',
      senderPaneKey: ''
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.on).toBeUndefined()
    expect(parsed.data?.senderPaneKey).toBeUndefined()
  })

  it('keeps empty on absent for a non-automation interrupt', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'dispatch:ctx_1',
      subject: 'Interrupt',
      type: 'status',
      interrupt: true,
      on: ''
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.on).toBeUndefined()
  })
})
