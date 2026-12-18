import { describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { muteCreatedWorkspace } from './worktree-notification-mute'

function failingClient(code: string): RuntimeClient {
  const call = vi.fn(async () => {
    throw new RuntimeClientError(code, `${code} from host`)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mute only uses `call`.
  return { call } as unknown as RuntimeClient
}

describe('worktree notification mute', () => {
  // Why: a thrown create looks lost, and its retry would create or launch a second worker.
  it('never fails a create whose mute an older or failing Orca refuses', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const code of ['method_not_found', 'runtime_timeout']) {
      await expect(
        muteCreatedWorkspace(
          failingClient(code),
          'repo::/wt',
          new Map([['mute-notifications', true]])
        )
      ).resolves.toEqual({ notificationsMuted: false })
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('do not retry the create'))
    warn.mockRestore()
  })
})
