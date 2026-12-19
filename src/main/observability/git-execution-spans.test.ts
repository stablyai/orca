import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withGitSpan } from './git-execution-spans'
import { setActiveSink, type TracerSink } from './tracer'

describe('withGitSpan failure cause', () => {
  const records: { exit?: { _tag: string; cause?: string } }[] = []
  const sink: TracerSink = {
    push(record: unknown) {
      records.push(record as (typeof records)[number])
    },
    flush() {},
    close() {}
  }

  beforeEach(() => {
    records.length = 0
    setActiveSink(sink)
  })

  afterEach(() => {
    setActiveSink(null)
  })

  async function failWith(error: Error): Promise<string | undefined> {
    await expect(
      withGitSpan({ args: ['diff', '--exit-code'] }, async () => {
        throw error
      })
    ).rejects.toBe(error)
    return records[0]?.exit?.cause
  }

  it('records the exit code of a failed git command', async () => {
    const error = Object.assign(new Error('boom'), { code: 128 })
    expect(await failWith(error)).toBe('Git command failed (exit 128)')
  })

  it('records the signal when the process was killed', async () => {
    const error = Object.assign(new Error('boom'), { code: null, signal: 'SIGKILL' })
    expect(await failWith(error)).toBe('Git command failed (signal SIGKILL)')
  })

  it('keeps the generic message and ignores string codes', async () => {
    const error = Object.assign(new Error('boom'), { code: 'ENOENT' })
    expect(await failWith(error)).toBe('Git command failed')
  })

  it('still labels cancellations and timeouts', async () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError', code: 1 })
    expect(await failWith(abort)).toBe('Git command cancelled')
  })
})
