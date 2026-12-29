import { lstat } from 'node:fs/promises'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { forEachFile } from './git-checkpoint-file-slices'
import { resolveContainedHostTarget } from './git-checkpoint-path-containment'
import type { SeededRestoreContext } from './git-checkpoint-restore-context'

const STAT_CONCURRENCY = 32

// Finds candidates only; the disk decides whether two spellings are one file.
function foldSpelling(relPath: string): string {
  return relPath.normalize('NFD').toLowerCase().toUpperCase().normalize('NFD')
}

async function isSameFile(left: string, right: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([
      lstat(left, { bigint: true }),
      lstat(right, { bigint: true })
    ])
    return a.dev === b.dev && a.ino === b.ino
  } catch (error) {
    // A leftover copy is better than a lost file.
    return !isDefinitiveAbsence(error)
  }
}

// Git folds only ASCII case, so it calls checkpoint files untracked once `état` is renamed to `État`.
export async function findRespelledCheckpointFiles(
  ctx: SeededRestoreContext,
  /** Prepended to the given files to make them relative to the top level. */
  pathPrefix: string,
  files: readonly string[]
): Promise<Set<string>> {
  const respelled = new Set<string>()
  if (files.length === 0) {
    return respelled
  }
  const fileBySpelling = new Map<string, string>()
  await forEachFile(files, (file) => {
    fileBySpelling.set(foldSpelling(`${pathPrefix}${file}`), file)
  })
  const { oidByPath } = await ctx.readCheckpointBlobs()
  const pairs: { file: string; checkpointPath: string }[] = []
  await forEachFile(oidByPath.keys(), (checkpointPath) => {
    const file = fileBySpelling.get(foldSpelling(checkpointPath))
    if (file !== undefined) {
      pairs.push({ file, checkpointPath })
    }
  })
  const resolve = (relPath: string) =>
    resolveContainedHostTarget(ctx.topTarget.cwd, relPath, ctx.wslDistro)?.hostPath
  await mapWithConcurrency(pairs, STAT_CONCURRENCY, async ({ file, checkpointPath }) => {
    const filePath = resolve(`${pathPrefix}${file}`)
    const heldPath = resolve(checkpointPath)
    if (filePath && heldPath && (await isSameFile(filePath, heldPath))) {
      respelled.add(file)
    }
  })
  return respelled
}
