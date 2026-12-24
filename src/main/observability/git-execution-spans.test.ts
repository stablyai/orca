import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withGitSpan } from './git-execution-spans'
import { setActiveSink, type TracerSink } from './tracer'

describe('withGitSpan failure cause', () => {
  const records: unknown[] = []
  const sink: TracerSink = {
    push(record) {
      records.push(record)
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

  async function expectCause(error: Error, cause: string): Promise<void> {
    await expect(
      withGitSpan({ args: ['diff', '--exit-code'] }, async () => {
        throw error
      })
    ).rejects.toBe(error)
    expect(records).toMatchObject([{ exit: { _tag: 'Failure', cause } }])
  }

  it('records the exit code of a failed git command', async () => {
    const error = Object.assign(new Error('boom'), { code: 128 })
    await expectCause(error, 'Git command failed (exit 128)')
  })

  it('records the signal when the process was killed', async () => {
    const error = Object.assign(new Error('boom'), { code: null, signal: 'SIGKILL' })
    await expectCause(error, 'Git command failed (signal SIGKILL)')
  })

  it('keeps the generic message and ignores string codes', async () => {
    const error = Object.assign(new Error('boom'), { code: 'ENOENT' })
    await expectCause(error, 'Git command failed')
  })

  it('still labels cancellations and timeouts', async () => {
    const abort = Object.assign(new Error('x'), { name: 'AbortError', code: 1 })
    await expectCause(abort, 'Git command cancelled')
  })
})
