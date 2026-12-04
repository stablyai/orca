import { expect, it } from 'vitest'
import { WORKTREE_RUNTIME_CAPABILITIES } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeClient } from '../runtime/client'
import type { RuntimeCallOptions } from '../runtime/connection/types'
import { requestWorktreeRemoval } from './worktree-removal-request'

it('sends the selector directly to current runtimes without fetching the worktree catalog', async () => {
  const requests: { method: string; params: unknown }[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The recording client implements the call transport used by the removal request.
  const client = {
    call: async (method: string, params: unknown, options?: RuntimeCallOptions) => {
      requests.push({
        method,
        params:
          options?.requestSelection?.paramsForStatus({
            capabilities: WORKTREE_RUNTIME_CAPABILITIES
          }) ?? params
      })
      return { result: { removed: true } }
    }
  } as unknown as RuntimeClient

  await expect(
    requestWorktreeRemoval(client, {
      worktree: 'name:fixture',
      force: true,
      runHooks: false,
      allowFailedArchiveHook: false
    })
  ).resolves.toEqual({ result: { removed: true } })
  expect(requests).toEqual([
    {
      method: 'worktree.rm',
      params: {
        worktree: 'name:fixture',
        force: true,
        runHooks: false,
        allowFailedArchiveHook: false,
        allowUnverifiedPtyStop: true,
        waitForBackgroundRemoval: true,
        guardChildWorkers: true
      }
    }
  ])
})
