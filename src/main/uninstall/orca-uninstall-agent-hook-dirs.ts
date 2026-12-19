import { lstat, readdir, realpath, rm, rmdir } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

function refusal(path: string): Error {
  return new Error(`Refusing to remove agent-hook dirs through a redirected path: ${path}`)
}

/** True when target exists validated: no component below root is a link (covers Windows junctions) and it resolves under root. */
async function assertPathNotRedirected(root: string, target: string): Promise<boolean> {
  const rel = relative(root, target)
  let current = root
  for (const part of rel.split(sep)) {
    current = join(current, part)
    let stats
    try {
      stats = await lstat(current)
    } catch (error) {
      if (isMissing(error)) {
        return false
      }
      throw error
    }
    if (stats.isSymbolicLink()) {
      throw refusal(current)
    }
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
  return true
}

/** Recursive rm must not traverse a linked entry into files outside the owned dir. */
async function assertTreeNotRedirected(dir: string): Promise<void> {
  if (!(await lstat(dir)).isDirectory()) {
    return
  }
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isSymbolicLink()) {
      throw refusal(path)
    }
    if (entry.isDirectory()) {
      await assertTreeNotRedirected(path)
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
  const existing: string[] = []
  for (const target of targets) {
    if (await assertPathNotRedirected(target.root, target.path)) {
      await assertTreeNotRedirected(target.path)
      existing.push(target.path)
    }
  }
  for (const path of existing) {
    await rm(path, { recursive: true, force: true })
  }
  const orcaDir = join(input.homeDir, '.orca')
  const orcaStats = await lstat(orcaDir).catch(() => null)
  if (
    orcaStats !== null &&
    !orcaStats.isSymbolicLink() &&
    (await readdir(orcaDir).catch(() => ['?'])).length === 0
  ) {
    await rmdir(orcaDir)
  }
}
