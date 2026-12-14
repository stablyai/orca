import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { REPO_HANDLERS } from './repo'

const CWD = resolve(tmpdir(), 'orca-repo-cli-cwd')

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca repo set --path', () => {
  it('rejects --force without --path and translates method_not_found to incompatible_runtime', async () => {
    const client = new RuntimeClient('/mock/orca', undefined, null, null)

    await expect(
      REPO_HANDLERS['repo set']!({
        flags: new Map<string, string | boolean>([
          ['repo', 'id:repo-1'],
          ['force', true]
        ]),
        client,
        cwd: CWD,
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })

    vi.spyOn(client, 'call').mockRejectedValue(
      new RuntimeClientError('method_not_found', 'Unknown method: repo.relocate')
    )
    await expect(
      REPO_HANDLERS['repo set']!({
        flags: new Map<string, string | boolean>([
          ['repo', 'id:repo-1'],
          ['path', '/abs/moved-repo']
        ]),
        client,
        cwd: CWD,
        json: true
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  })

  it('rejects a relative remote --path even alongside a valid visibility change', async () => {
    const remoteClient = new RuntimeClient('/mock/orca', undefined, null, 'remote-env-1')
    vi.spyOn(remoteClient, 'call').mockRejectedValue(new Error('Unexpected remote write'))

    await expect(
      REPO_HANDLERS['repo set']!({
        flags: new Map<string, string | boolean>([
          ['repo', 'id:repo-1'],
          ['path', './relative-repo'],
          ['external-worktree-visibility', 'show']
        ]),
        client: remoteClient,
        cwd: CWD,
        json: true
      })
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  })
})
