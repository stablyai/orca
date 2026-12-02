import { lstat, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { unsupported } from './worker-lifecycle-codex-command'
import { pathIsSafe } from './worker-lifecycle-codex-image'

type PathIdentity = { path: string; identity: string; directory: boolean }

/** Conservative legacy roots; excluding tmp in Codex never makes this check less restrictive. */
export async function assertWorkerLifecycleCustodyPaths(input: {
  cwd: string
  env: Readonly<NodeJS.ProcessEnv>
  custodyPaths: readonly string[]
  possiblyMissingPaths?: readonly string[]
}): Promise<void> {
  const cache = new Map<string, Promise<PathIdentity>>()
  function inspect(path: string): Promise<PathIdentity> {
    if (!pathIsSafe(path)) {
      unsupported()
    }
    let pending = cache.get(path)
    if (!pending) {
      pending = realpath(path).then(async (canonical) => {
        const info = await stat(canonical, { bigint: true })
        return {
          path: canonical,
          identity: `${info.dev}:${info.ino}`,
          directory: info.isDirectory()
        }
      })
      cache.set(path, pending)
    }
    return pending
  }
  const writable = new Set<string>()
  const roots = new Set([
    input.cwd,
    '/tmp',
    tmpdir(),
    ...(process.env.TMPDIR ? [process.env.TMPDIR] : []),
    ...(input.env.TMPDIR ? [input.env.TMPDIR] : [])
  ])
  for (const root of roots) {
    const identity = await inspect(root)
    if (!identity.directory) {
      unsupported()
    }
    writable.add(identity.identity)
  }
  const checked = new Set<string>()
  async function assertOutsideRoots(path: string): Promise<void> {
    for (let depth = 0; ; depth++) {
      if (depth >= 128) {
        unsupported()
      }
      const current = await inspect(path)
      if (writable.has(current.identity)) {
        throw new Error('Worker lifecycle custody paths overlap sandbox writable roots.')
      }
      if (checked.has(current.path)) {
        return
      }
      checked.add(current.path)
      const parent = dirname(current.path)
      if (parent === current.path) {
        return
      }
      path = parent
    }
  }
  const paths = [...input.custodyPaths]
  for (let path of input.possiblyMissingPaths ?? []) {
    if (!pathIsSafe(path)) {
      unsupported()
    }
    for (let depth = 0; ; depth++) {
      if (depth >= 128) {
        unsupported()
      }
      try {
        await lstat(path)
        paths.push(path)
        break
      } catch (error) {
        if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
          throw error
        }
        const parent = dirname(path)
        if (parent === path) {
          unsupported()
        }
        path = parent
      }
    }
  }
  for (let path of paths) {
    // Check every lexical parent too: a writable intermediate symlink can point back outside.
    for (let depth = 0; ; depth++) {
      if (depth >= 128) {
        unsupported()
      }
      await assertOutsideRoots(path)
      const parent = dirname(path)
      if (parent === path) {
        break
      }
      path = parent
    }
  }
}
