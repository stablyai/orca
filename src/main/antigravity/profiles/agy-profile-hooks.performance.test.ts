import { expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as roots from '../../orca-profiles/profile-storage-paths'
import * as files from '../antigravity-private-file'
import * as json from '../../agent-hooks/installation/configuration/hooks-json-read'
import { reconcileProfileHooks } from './agy-profile-hooks'
import { antigravityProfilesRoot } from './antigravity-profile-paths'

it.each([100, 1000])(
  'reads and parses each of %i unchanged files once across refresh and install',
  async (count) => {
    const data = await mkdtemp(join(tmpdir(), 'agy-profile-scale-'))
    const root = antigravityProfilesRoot(data)
    vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
    try {
      const accounts = Array.from({ length: count }, (_, i) => ({
        id: `account-${i}`,
        email: null,
        subject: null,
        createdAt: 1,
        updatedAt: 1,
        authMethod: 'consumer',
        needsReauth: false
      }))
      for (const { id } of accounts) {
        await mkdir(join(root, id, 'antigravity-cli'), { recursive: true, mode: 0o700 })
      }
      await writeFile(
        join(root, '.accounts.json'),
        JSON.stringify({ revision: '1', accounts, selectedAccountId: null }),
        { mode: 0o600 }
      )
      expect((await reconcileProfileHooks('install')).state).toBe('installed')
      const reads = vi.spyOn(files, 'readPrivateBytes')
      const parses = vi.spyOn(json, 'parseHooksJsonText')
      expect((await reconcileProfileHooks('refresh')).state).toBe('installed')
      expect((await reconcileProfileHooks('install')).state).toBe('installed')
      expect(reads.mock.calls.filter(([file]) => file.endsWith('hooks.json'))).toHaveLength(count)
      expect(parses).toHaveBeenCalledTimes(count)
    } finally {
      vi.restoreAllMocks()
      await rm(data, { recursive: true, force: true })
    }
  },
  120000
)
