import { describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { REPO_HANDLERS } from './repo'

describe('repo set --badge-color', () => {
  it('rejects an empty value before saving the other flags', async () => {
    const client = new RuntimeClient('/unused', 1_000, null, null)
    const call = vi.spyOn(client, 'call').mockRejectedValue(new Error('unexpected runtime call'))
    const flags = new Map([
      ['repo', 'id:r'],
      ['badge-color', ''],
      ['external-worktree-visibility', 'show']
    ])

    await expect(
      REPO_HANDLERS['repo set']({ flags, client, cwd: '/', json: true })
    ).rejects.toThrow('--badge-color must be a hex color')
    expect(call).not.toHaveBeenCalled()
  })
})
