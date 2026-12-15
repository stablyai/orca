import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { WORKSPACE_CLEANUP_HANDLERS } from './workspace-cleanup'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('workspace cleanup run timeout hint', () => {
  it('keeps the selected server on the cleanup report follow-up command', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    vi.spyOn(client, 'call').mockRejectedValue(
      new RuntimeClientError('runtime_timeout', 'Timed out waiting for remote runtime.')
    )
    await expect(
      WORKSPACE_CLEANUP_HANDLERS['workspace cleanup run']({
        flags: new Map([['environment', 'build-box']]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toThrow('`orca workspace cleanup report --environment build-box`')

    await expect(
      WORKSPACE_CLEANUP_HANDLERS['workspace cleanup run']({
        flags: new Map([['environment', 'Local']]),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toThrow('`orca workspace cleanup report --environment local`')

    await expect(
      WORKSPACE_CLEANUP_HANDLERS['workspace cleanup run']({
        flags: new Map(),
        client,
        cwd: '/unused',
        json: true
      })
    ).rejects.toThrow('`orca workspace cleanup report`.')
  })
})
