import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { REPO_HANDLERS } from './repo'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('repo set --browser-profile unknown profile hint', () => {
  it('keeps the selected server on the tab profile list follow-up command', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    vi.spyOn(client, 'call').mockResolvedValue({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'runtime-1' },
      result: { profiles: [] }
    })
    const set = (flags: Map<string, string | boolean>) =>
      REPO_HANDLERS['repo set']!({ flags, client, cwd: '/unused', json: true })

    await expect(
      set(
        new Map([
          ['repo', 'id:r1'],
          ['browser-profile', 'missing'],
          ['environment', 'build-box']
        ])
      )
    ).rejects.toThrow('`orca browser tab profile list --environment build-box`')

    await expect(
      set(
        new Map([
          ['repo', 'id:r1'],
          ['browser-profile', 'missing'],
          ['environment', 'Local']
        ])
      )
    ).rejects.toThrow('`orca browser tab profile list --environment local`')

    await expect(
      set(
        new Map([
          ['repo', 'id:r1'],
          ['browser-profile', 'missing']
        ])
      )
    ).rejects.toThrow('`orca browser tab profile list` to see profile ids.')
  })
})
