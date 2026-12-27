import { lstat, readdir, realpath, rm, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { localRepositoryWorktrees } from './local-repository-worktrees.mjs'
import { parseReclaimArguments } from './reclaim-worktree-command.mjs'
import { bunTypecheckCacheParent } from '../typecheck/project-execution/bun-typecheck-cache.mjs'
import { tsrsTypecheckCacheParent } from '../typecheck/project-execution/tsrs-typecheck-compiler.mjs'

export const TYPECHECK_CACHE_MIN_AGE_DAYS = 7

async function latestEntryMtimeMs(dir, dirMtimeMs) {
  let latest = dirMtimeMs
  const entries = await readdir(dir).catch(() => [])
  for (const name of entries) {
    const info = await lstat(join(dir, name)).catch(() => null)
    if (info && info.mtimeMs > latest) {
      latest = info.mtimeMs
    }
  }
  return latest
}

export async function reclaimTypecheckCaches({
  repoRoot = process.cwd(),
  apply = false,
  excludeWorktree,
  minAgeDays = TYPECHECK_CACHE_MIN_AGE_DAYS,
  nowMs = Date.now(),
  worktrees,
  report = console.log
} = {}) {
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0) {
    throw new Error('Typecheck cache age must be a non-negative number')
  }
  const excluded = excludeWorktree ? await realpath(excludeWorktree).catch(() => null) : null
  const roots = worktrees ?? (await localRepositoryWorktrees(repoRoot)).worktrees
  const cutoff = nowMs - minAgeDays * 86_400_000
  let removed = 0
  for (const worktree of new Set(roots)) {
    const canonical = await realpath(worktree).catch(() => null)
    if (!canonical || canonical === excluded) {
      continue
    }
    for (const parent of [
      tsrsTypecheckCacheParent(canonical),
      bunTypecheckCacheParent(canonical)
    ]) {
      // A linked .cache or typecheck ancestor can redirect the entire sweep outside this worktree.
      if ((await realpath(parent).catch(() => null)) !== parent) {
        continue
      }
      const names = await readdir(parent).catch(() => [])
      let removedInWorktree = 0
      for (const name of names) {
        const path = join(parent, name)
        const info = await lstat(path).catch(() => null)
        if (!info?.isDirectory()) {
          continue
        }
        const latestMtimeMs = await latestEntryMtimeMs(path, info.mtimeMs)
        if (latestMtimeMs > cutoff) {
          continue
        }
        if (apply) {
          if ((await realpath(path).catch(() => null)) !== path) {
            continue
          }
          const current = await lstat(path).catch(() => null)
          if (!current?.isDirectory() || current.ino !== info.ino || current.mtimeMs > cutoff) {
            continue
          }
          await rm(path, { recursive: true, force: true, maxRetries: 3 })
        }
        removed += 1
        removedInWorktree += 1
        report(`${apply ? 'removed' : 'would remove'} typecheck cache ${JSON.stringify(path)}`)
      }
      if (apply && removedInWorktree > 0 && (await realpath(parent).catch(() => null)) === parent) {
        await rmdir(parent).catch(() => {})
        await rmdir(join(canonical, '.cache', 'typecheck')).catch(() => {})
      }
    }
  }
  report(
    `${apply ? 'Removed' : 'Would remove'} ${removed} typecheck cache(s) idle for ${minAgeDays}+ days.`
  )
  return { entries: removed }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const options = parseReclaimArguments(process.argv.slice(2))
  if (options.help) {
    console.log('Usage: pnpm reclaim-space [--apply] [--repo DIRECTORY]')
  } else {
    reclaimTypecheckCaches(options).catch((error) => {
      console.error(error.message)
      process.exitCode = 1
    })
  }
}
