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

describe('SendParams --chat new --agent/--model', () => {
  it('refuses --agent or --model without --chat new', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      subject: 'Review PR',
      agent: 'codex'
    })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues).toMatchObject([
      { path: ['agent'], message: '--agent and --model require --chat new.' }
    ])
  })

  it('refuses an unknown --agent', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      chat: 'new',
      subject: 'Review PR',
      agent: 'not-an-agent'
    })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues[0]?.path).toEqual(['agent'])
  })

  it('accepts --agent and --model with --chat new', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      chat: 'new',
      subject: 'Review PR',
      agent: 'codex',
      model: 'gpt-5'
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data).toMatchObject({ chat: 'new', agent: 'codex', model: 'gpt-5' })
  })
})
