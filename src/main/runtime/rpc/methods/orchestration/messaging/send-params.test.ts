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

describe('SendParams --chat new --agent/--model/--effort', () => {
  it('refuses --agent, --model, or --effort without --chat new', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      subject: 'Review PR',
      agent: 'codex'
    })
    expect(parsed.success).toBe(false)
    expect(parsed.error?.issues).toMatchObject([
      { path: ['agent'], message: '--agent, --model, and --effort require --chat new.' }
    ])

    const parsedEffort = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      subject: 'Review PR',
      effort: 'high'
    })
    expect(parsedEffort.success).toBe(false)
    expect(parsedEffort.error?.issues).toMatchObject([
      { path: ['effort'], message: '--agent, --model, and --effort require --chat new.' }
    ])
  })

  it('refuses --agent, --model, or --effort on --on / --on-client peer sends', () => {
    const parsedRemote = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      chat: 'new',
      on: 'server-1',
      subject: 'Review PR',
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high'
    })
    expect(parsedRemote.success).toBe(false)
    expect(parsedRemote.error?.issues).toMatchObject([
      {
        path: ['agent'],
        message: '--agent, --model, and --effort are only supported for local bot chats.'
      }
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

  it('accepts --agent, --model, and --effort with --chat new', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      to: 'bot:Reviewer',
      chat: 'new',
      subject: 'Review PR',
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high'
    })
    expect(parsed.success).toBe(true)
    expect(parsed.data).toMatchObject({
      chat: 'new',
      agent: 'codex',
      model: 'gpt-5',
      effort: 'high'
    })
  })
})
