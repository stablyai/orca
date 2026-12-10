import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_WORKER_TERMINAL_HANDLERS } from './worker-terminal-handlers'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orchestration worker-list', () => {
  it.each([
    ['cursor', 'Missing value for --cursor'],
    ['limit', 'Missing value for --limit.'],
    [
      'terminal-state',
      "invalid --terminal-state '', expected one of: active, reclaimable, retained, release_pending, release_unknown, released"
    ]
  ])('rejects an empty --%s before resolving the bound Run', async (option, message) => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected runtime call'))

    await expect(
      ORCHESTRATION_WORKER_TERMINAL_HANDLERS['orchestration worker-list']({
        flags: new Map([[option, '']]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument', message })
    expect(call).not.toHaveBeenCalled()
  })
})
