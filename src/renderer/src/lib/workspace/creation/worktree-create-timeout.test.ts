import { describe, expect, it } from 'vitest'
import { readWorktreeCreateTimeoutSeconds } from './worktree-create-timeout'

// From worktreeAddTimeoutMessage in main: hosts send only this text, so losing it brings the raw text back.
const HOST_MESSAGE =
  'Creating the worktree took longer than 200 seconds, so Orca stopped Git. To allow more time, set ORCA_WORKTREE_ADD_TIMEOUT_MS.'

describe('readWorktreeCreateTimeoutSeconds', () => {
  it('reads the limit from what the host sends over IPC and RPC', () => {
    expect(readWorktreeCreateTimeoutSeconds(new Error(HOST_MESSAGE))).toBe(200)
    expect(
      readWorktreeCreateTimeoutSeconds(
        new Error(
          `Error invoking remote method 'worktrees:create': GitCommandTimeoutError: ${HOST_MESSAGE}`
        )
      )
    ).toBe(200)
  })
})
