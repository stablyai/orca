import { stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-path-resolution'
import {
  codexHomeRolloutRelativePath,
  isArchivedCodexRolloutPath,
  toCodexTrustedPathComparisonCopy
} from './codex-rollout-layout'

function localPath(path: string) {
  const copy = toCodexTrustedPathComparisonCopy(path)
  return copy && (process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(copy) : isAbsolute(copy))
    ? copy
    : undefined
}

export function codexRolloutLocation(path: string) {
  const file = localPath(path)
  if (!file) {
    return
  }
  const folder = dirname(file)
  const home = isArchivedCodexRolloutPath(file) ? dirname(folder) : join(folder, '../../../..')
  const tail = codexHomeRolloutRelativePath(home, file)
  return tail ? { home, tail } : undefined
}

export async function codexRolloutPathInHome(path: string, home: string) {
  const target = localPath(home || getSystemCodexHomePath())
  const location = target && codexRolloutLocation(path)
  if (!target || !location) {
    return
  }
  const candidate = join(target, location.tail)
  if (candidate === path) {
    return
  }
  // The rollout may not exist yet, but both names must reach the same directory.
  const folders = await withTimeout(
    Promise.all([path, candidate].map((file) => stat(dirname(file), { bigint: true }))),
    100,
    undefined
  )
  if (!folders) {
    return
  }
  const [a, b] = folders
  return a.isDirectory() && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev
    ? candidate
    : undefined
}
