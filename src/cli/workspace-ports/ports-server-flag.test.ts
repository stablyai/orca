import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { PORTS_HANDLERS } from './ports'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('ports --worktree native folder follow-up hint', () => {
  it('keeps the selected server on the host-wide ports follow-up command', async () => {
    const client = new RuntimeClient('/unused', undefined, null, null, 'orca')
    const ports = (flags: Map<string, string | boolean>) =>
      PORTS_HANDLERS.ports!({ flags, client, cwd: '/unused', json: true })

    await expect(
      ports(
        new Map([
          ['worktree', 'folder:folder-1'],
          ['environment', 'build-box']
        ])
      )
    ).rejects.toThrow('`orca ports --all --worktree folder:folder-1 --environment build-box`')

    await expect(
      ports(
        new Map([
          ['worktree', 'folder:folder-1'],
          ['environment', 'Local']
        ])
      )
    ).rejects.toThrow('`orca ports --all --worktree folder:folder-1 --environment local`')

    await expect(ports(new Map([['worktree', 'folder:folder-1']]))).rejects.toThrow(
      '`orca ports --all --worktree folder:folder-1` to list every listener on the host.'
    )
  })
})
