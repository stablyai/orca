import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, isAbsolute } from 'node:path'
import { expect, it, vi } from 'vitest'
import { scanCodexUsageFiles } from '../../codex-usage/scanner'
import {
  readUsageSourceCache,
  writeUsageSourceCache,
  splitUsageCacheFile,
  usageSourceCachePath
} from '../cache/usage-source-cache-file'
import { getUsageWorktreeFingerprint } from './usage-worktree-refs'
import type { CodexUsagePersistedFile } from '../../codex-usage/types'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'

const guard = vi.hoisted(() => ({ root: '' }))
function admitted(path: string) {
  if (guard.root) {
    const sub = relative(guard.root, path)
    if (isAbsolute(sub) || sub.startsWith('..')) {
      throw new Error(`Unconfined enumeration: ${path}`)
    }
  }
}
vi.mock('node:fs', async (load) => {
  const fs = await load<typeof Fs>()
  return {
    ...fs,
    readdirSync: (...args: Parameters<typeof fs.readdirSync>) => {
      admitted(String(args[0]))
      return fs.readdirSync(...args)
    }
  }
})
vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof FsPromises>()
  return {
    ...fs,
    readdir: (...args: Parameters<typeof fs.readdir>) => {
      admitted(String(args[0]))
      return fs.readdir(...args)
    }
  }
})

it('reattributes unchanged Codex history from old sidecars and inline caches once without losing tokens', async () => {
  const root = await mkdtemp(join(tmpdir(), 'usage-attribution-migration-'))
  guard.root = root
  for (const key of [
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
    'ORCA_USER_DATA_PATH',
    'CODEX_HOME'
  ]) {
    vi.stubEnv(key, root)
  }
  installFakeAppEnvironment({ getPath: () => root })
  try {
    const project = join(root, 'project'),
      alias = join(root, 'link')
    await mkdir(project)
    await symlink(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const directory = join(root, '.codex', 'sessions')
    await mkdir(directory, { recursive: true })
    const timestamp = '2026-01-02T00:30:00.000Z'
    await writeFile(
      join(directory, 'session.jsonl'),
      `${[
        { type: 'session_meta', timestamp, payload: { id: 's', cwd: alias } },
        { type: 'turn_context', timestamp, payload: { turn_id: 't', cwd: alias, model: 'gpt-5' } },
        {
          type: 'event_msg',
          timestamp,
          payload: {
            type: 'token_count',
            info: {
              total_token_usage: {
                input_tokens: 100,
                cached_input_tokens: 20,
                output_tokens: 10,
                reasoning_output_tokens: 0,
                total_tokens: 110
              }
            }
          }
        }
      ]
        .map((row) => JSON.stringify(row))
        .join('\n')}\n`
    )
    const old = await scanCodexUsageFiles([], [])
    expect(old.sessions[0]).toMatchObject({ totalTokens: 110, primaryWorktreeId: null })
    const refs = [{ path: alias, repoId: 'repo', worktreeId: 'child', displayName: 'Project' }]
    const worktreeFingerprint = getUsageWorktreeFingerprint(new Map([['repo', refs]]))
    const ref = { path: join(root, 'sidecar.json'), schemaVersion: 7, worktreeFingerprint }
    await writeFile(ref.path, JSON.stringify({ ...ref, sources: old.processedFiles }))
    const loaded = await readUsageSourceCache<CodexUsagePersistedFile>(ref)
    expect(loaded[0].ownedEventKeys).toEqual(old.processedFiles[0].ownedEventKeys)
    const migrated = await scanCodexUsageFiles(refs, loaded)
    expect(migrated.sessions[0]).toMatchObject({
      totalTokens: 110,
      totalCachedInputTokens: 20,
      primaryWorktreeId: 'child'
    })
    expect(migrated.dailyAggregates[0]).toMatchObject({
      projectKey: 'worktree:child',
      totalTokens: 110
    })
    await writeUsageSourceCache(ref, migrated.processedFiles)
    const warm = await readUsageSourceCache<CodexUsagePersistedFile>(ref)
    expect(warm).toEqual(migrated.processedFiles)
    expect((await scanCodexUsageFiles(refs, warm)).sessions).toEqual(migrated.sessions)
    const inline = join(root, 'legacy.json')
    await writeFile(
      inline,
      JSON.stringify({ schemaVersion: 7, worktreeFingerprint, processedFiles: old.processedFiles })
    )
    await splitUsageCacheFile({ cacheFile: inline, sourceKey: 'processedFiles' })
    const split = await readUsageSourceCache<CodexUsagePersistedFile>({
      ...ref,
      path: usageSourceCachePath(inline)
    })
    expect((await scanCodexUsageFiles(refs, split)).sessions).toEqual(migrated.sessions)
  } finally {
    guard.root = ''
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
