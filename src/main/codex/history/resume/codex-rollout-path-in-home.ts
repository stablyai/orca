import { dirname, isAbsolute, join } from 'node:path'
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
