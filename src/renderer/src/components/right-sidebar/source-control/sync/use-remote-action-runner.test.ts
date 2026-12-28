import { describe, expect, it } from 'vitest'
import { remoteActionCompletionStatus } from './use-remote-action-runner'

describe('remoteActionCompletionStatus', () => {
  it('marks a completed action superseded after a newer action starts', () => {
    expect(remoteActionCompletionStatus(3, 4)).toBe('superseded')
    expect(remoteActionCompletionStatus(3, 3)).toBe('ok')
  })
})
