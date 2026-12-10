import { describe, expect, it } from 'vitest'
import { workerTaskTitle } from './worker-terminal-claim'

const LONE_SURROGATE = /[\uD800-\uDFFF]/u

describe('workerTaskTitle', () => {
  it('caps the spec fallback without splitting a surrogate pair', () => {
    const title = workerTaskTitle({ task_title: null, spec: `${'a'.repeat(79)}😀tail` })

    expect(title).toBe('a'.repeat(79))
    expect(LONE_SURROGATE.test(title!)).toBe(false)
  })

  it('uses the first spec line and prefers a task title', () => {
    expect(workerTaskTitle({ task_title: null, spec: 'line one\nline two' })).toBe('line one')
    expect(workerTaskTitle({ task_title: 'named', spec: 'spec' })).toBe('named')
    expect(workerTaskTitle(undefined)).toBeUndefined()
  })
})
