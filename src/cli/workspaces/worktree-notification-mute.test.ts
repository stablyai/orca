import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { muteCreated } from './worktree-notification-mute'

describe('worktree create --mute-notifications', () => {
  // Why: a thrown create looks lost, and its retry would create or launch a second worker.
  it('never fails a create whose mute Orca refuses', async () => {
    const call = vi.fn(async () => {
      throw new RuntimeClientError('method_not_found', 'Unknown method')
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mute only uses `call`.
    const client = { call } as unknown as RuntimeClient
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(
        muteCreated(client, 'repo::/wt', new Map([['mute-notifications', true]]))
      ).resolves.toEqual({ notificationsMuted: false })
    } finally {
      warn.mockRestore()
    }
  })
})
