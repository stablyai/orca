import { parseTree } from 'jsonc-parser'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as publish from '../../../shared/file-write/windows-retry-file-operations'
import { ANTIGRAVITY_SESSION_STORE_HOOKS as stores } from '../antigravity-session-store-hooks'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import { credential } from '../native-account-test-fixtures'
import { expect, it, vi } from 'vitest'
import { open, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as roots from '../../orca-profiles/profile-storage-paths'
import * as files from '../antigravity-private-file'
import * as json from '../../agent-hooks/installation/configuration/hooks-json-read'
import { verified, reconcileProfileHooks } from './agy-profile-hooks'
import { antigravityProfilesRoot } from './antigravity-profile-paths'

vi.mock('jsonc-parser', { spy: true })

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
      vi.mocked(parseTree).mockClear()
      const reads = vi.spyOn(files, 'readPrivateBytes')
      const parses = vi.spyOn(json, 'parseHooksJsonText')
      expect((await reconcileProfileHooks('refresh')).state).toBe('installed')
      expect(parses).toHaveBeenCalledTimes(count)
      expect(parseTree).toHaveBeenCalledTimes(count)
      expect((await reconcileProfileHooks('install')).state).toBe('installed')
      expect(reads.mock.calls.filter(([file]) => file.endsWith('hooks.json'))).toHaveLength(count)
      expect(parses).toHaveBeenCalledTimes(count)
      expect(parseTree).toHaveBeenCalledTimes(count)
      reads.mockRestore()
      parses.mockRestore()
      vi.mocked(parseTree).mockClear()
      const raw = JSON.stringify({ pad: 'x'.repeat(65536) })
      for (const { id } of accounts) {
        await writeFile(join(root, id, 'config', 'hooks.json'), raw)
      }
      await reconcileProfileHooks('refresh')
      await reconcileProfileHooks('install', () => false)
      expect(parseTree).toHaveBeenCalledTimes(count)
      expect(verified.size).toBe(count)
      const retained = Array.from(verified.values()).reduce(
        (sum, v) => sum + Buffer.byteLength(Reflect.get(v, 'install') ?? ''),
        0
      )
      expect(retained).toBe(0)
      vi.mocked(parseTree).mockClear()
      vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
      const app = join(data, '.gemini', 'antigravity-cli')
      const slot = antigravitySessionSlotDir(data, 'old')
      await mkdir(app, { recursive: true })
      await mkdir(join(slot, 'conversations'), { recursive: true })
      await writeFile(join(slot, 'conversations', 'parent.db'), 'history')
      await writeFile(join(app, 'antigravity-oauth-token'), credential('test'))
      const id = join(app, 'installation_id')
      await writeFile(id, '01234567-1234-1234-1234-123456789abc')
      const env = { HOME: data, USERPROFILE: data, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' }
      const resume = () =>
        stores.prepareSessionStore!({
          sessionId: 'old',
          resumeNativeId: 'parent',
          env,
          dataDirectory: data,
          assertCurrent: () => {}
        })
      await resume()
      const handle = await open(id)
      const sync = vi.spyOn(Object.getPrototypeOf(handle), 'sync')
      await handle.close()
      const rename = vi.spyOn(publish, 'renameFileWithWindowsRetryAsync')
      for (let i = 0; i < count; i++) {
        await resume()
      }
      expect(rename).not.toHaveBeenCalled()
      expect(sync).not.toHaveBeenCalled()
      await writeFile(id, 'abcdef01-1234-1234-1234-123456789abc')
      await resume()
      expect(rename).toHaveBeenCalledTimes(1)
      expect(sync).toHaveBeenCalled()
    } finally {
      vi.restoreAllMocks()
      await rm(data, { recursive: true, force: true })
    }
  },
  120000
)
