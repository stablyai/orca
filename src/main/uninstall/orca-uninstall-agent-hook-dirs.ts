import type { Stats } from 'node:fs'
import { lstat, readdir, realpath, rm, rmdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

type PathIdentity = { dev: number; ino: number }

/** Only ENOENT/ENOTDIR mean a path is absent; every other error must surface, not read as missing. */
export function isMissingPathError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

function refusal(path: string): Error {
  return new Error(`Refusing to remove agent-hook dirs through a redirected path: ${path}`)
}

/**
 * Identities of the validated components when the target exists (null when absent): no component
 * below root is a link (covers Windows junctions) and it resolves under root.
 */
async function assertPathNotRedirected(
  root: string,
  target: string
): Promise<Map<string, PathIdentity> | null> {
  const rel = relative(root, target)
  const identities = new Map<string, PathIdentity>()
  let current = root
  for (const part of rel.split(sep)) {
    current = join(current, part)
    let stats
    try {
      stats = await lstat(current)
    } catch (error) {
      if (isMissingPathError(error)) {
        return null
      }
      throw error
    }
    if (stats.isSymbolicLink()) {
      throw refusal(current)
    }
    identities.set(current, { dev: stats.dev, ino: stats.ino })
  }
  const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)])
  const expected = join(realRoot, rel)
  const contained =
    process.platform === 'win32'
      ? realTarget.toLowerCase() === expected.toLowerCase()
      : realTarget === expected
  if (!contained) {
    throw refusal(target)
  }
  return identities
}

/** Recursive rm must not traverse a linked entry into files outside the owned dir. */
async function assertTreeNotRedirected(
  dir: string,
  identities: Map<string, PathIdentity>
): Promise<void> {
  if (!(await lstat(dir)).isDirectory()) {
    return
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      throw refusal(path)
    }
    const stats = await lstat(path)
    identities.set(path, { dev: stats.dev, ino: stats.ino })
    if (entry.isDirectory()) {
      await assertTreeNotRedirected(path, identities)
    }
  }
}

// Node has no handle-relative deletion on Windows, so re-verify the validated identities
// immediately before rm; a same-user writer can still swap paths during rm itself.
async function assertIdentitiesUnchanged(identities: Map<string, PathIdentity>): Promise<void> {
  for (const [path, identity] of identities) {
    let stats: Stats
    try {
      stats = await lstat(path)
    } catch {
      throw refusal(path)
    }
    if (stats.isSymbolicLink() || stats.dev !== identity.dev || stats.ino !== identity.ino) {
      throw refusal(path)
    }
  }
}

/**
 * Deletes only Orca-owned agent-hook dirs; refuses (deleting nothing) when any path component or
 * contained entry is redirected, and removes an emptied, unredirected ~/.orca only.
 */
export async function removeOrcaOwnedAgentHookDirs(input: {
  homeDir: string
  userDataPath?: string
}): Promise<void> {
  if (!input.homeDir.trim()) {
    throw new Error('Refusing to remove agent-hook scripts without a home directory')
  }
  if (input.userDataPath !== undefined && !input.userDataPath.trim()) {
    throw new Error('Refusing to remove agent-hook runtime files without a userData directory')
  }
  // The trusted base is the parent of each root, so a redirected app segment itself (a linked
  // userData profile, say) is checked; redirection above the base (OS profile moves) is not.
  const targets = [
    { root: input.homeDir, path: join(input.homeDir, '.orca', 'agent-hooks') },
    ...(input.userDataPath
      ? [
          {
            root: dirname(input.userDataPath),
            path: join(input.userDataPath, 'agent-hooks')
          }
        ]
      : [])
  ]
  // Validate every target before deleting any, so a refusal leaves all of them intact.
  const existing: { path: string; identities: Map<string, PathIdentity> }[] = []
  for (const target of targets) {
    const identities = await assertPathNotRedirected(target.root, target.path)
    if (identities) {
      await assertTreeNotRedirected(target.path, identities)
      existing.push({ path: target.path, identities })
    }
  }
  for (const { path, identities } of existing) {
    await assertIdentitiesUnchanged(identities)
    await rm(path, { recursive: true, force: true })
  }
  const orcaDir = join(input.homeDir, '.orca')
  const orcaStats = await lstat(orcaDir).catch(() => null)
  const orcaIdentity = existing[0]?.identities.get(orcaDir)
  if (
    orcaStats !== null &&
    !orcaStats.isSymbolicLink() &&
    (!orcaIdentity || (orcaStats.dev === orcaIdentity.dev && orcaStats.ino === orcaIdentity.ino)) &&
    (await readdir(orcaDir).catch(() => ['?'])).length === 0
  ) {
    await rmdir(orcaDir)
  }
}
