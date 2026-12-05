import { describe, expect, it } from 'vitest'
import { getCompiledSchema } from '../../../../../schema-validation/zod-schema-compilation'
import { SendParams } from './send-params'
import { ORCHESTRATION_COMMAND_SPECS } from '../../../../../../cli/specs/orchestration'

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

function replyHintNote(): string {
  const spec = ORCHESTRATION_COMMAND_SPECS.find(
    (entry) =>
      entry.path.length === 2 && entry.path[0] === 'orchestration' && entry.path[1] === 'send'
  )
  const note = spec?.notes?.find((line) => line.startsWith('To answer a worker question'))
  if (!note) {
    throw new Error('expected the send help to point at orchestration reply')
  }
  return note
}

describe('orchestration reply guidance avoids a quoted --body', () => {
  // A reporter copies these literally; `--body "<answer>"` runs backticks before Orca sees the answer.
  it('send help answers with --body-file, not --body', () => {
    const note = replyHintNote()
    expect(note).toContain('--body-file <path>')
    expect(note).not.toContain('--body <text>')
  })

  it('the invalid --type error answers with --body-file, not --body', () => {
    const parsed = getCompiledSchema(SendParams).safeParse({
      subject: 'hi',
      body: 'x',
      type: 'not_a_type'
    })
    const message = parsed.error?.issues.map((issue) => issue.message).join('\n') ?? ''
    expect(message).toContain('--body-file <path>')
    expect(message).not.toContain('--body <text>')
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
