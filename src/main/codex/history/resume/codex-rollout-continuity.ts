import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { sameFile } from '../bridges/codex-legacy-session-copy-name-ops'

export class CodexRolloutContinuityError extends Error {
  constructor() {
    super('Cannot verify Codex history. Switch back to the previous account to continue.')
  }
}

export async function assertCodexRolloutContinuity(
  sourcePath: string,
  targetPath: string
): Promise<void> {
  const [source, target] = await Promise.all([
    lstat(sourcePath, { bigint: true }),
    lstat(targetPath, { bigint: true })
  ])
  if (source.isFile() && target.isFile()) {
    if (sameFile(source, target)) {
      return
    }
    if (source.size > 0n && source.size === target.size) {
      const [left, right] = await Promise.all([
        fileDigest(sourcePath, source),
        fileDigest(targetPath, target)
      ])
      if (
        left &&
        left === right &&
        unchanged(source, await lstat(sourcePath, { bigint: true })) &&
        unchanged(target, await lstat(targetPath, { bigint: true }))
      ) {
        return
      }
    }
  }
  throw new CodexRolloutContinuityError()
}

function unchanged(before: BigIntStats, after: BigIntStats): boolean {
  return (
    sameFile(before, after) &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  )
}

async function fileDigest(filePath: string, expected: BigIntStats): Promise<string | null> {
  const file = await open(filePath, 'r')
  try {
    if (!unchanged(expected, await file.stat({ bigint: true }))) {
      return null
    }
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk)
    }
    return hash.digest('hex')
  } finally {
    await file.close()
  }
}
