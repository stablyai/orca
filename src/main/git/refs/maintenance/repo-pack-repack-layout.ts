import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { isDefaultObjectsPath, resolveCommonDirPath } from './repo-pack-repack-guards'

/** Asks Git where the repo keeps its objects; `readRepackLayout` reads the answer. */
export const REPACK_LAYOUT_ARGS = [
  'rev-parse',
  '--path-format=absolute',
  '--git-dir',
  '--git-common-dir',
  '--git-path',
  'objects',
  '--is-shallow-repository'
]

type RepackLayout = {
  /** The Git directory as Git spelled it, for `--git-dir`. */
  pinnedGitDir: string
  commonDir: string
  hostGitDir: string
  isShallow: boolean
}

/** Where a repack would work, or why it must not: an unreadable answer, a redirected object folder,
 *  or a checkout whose `.git` file points into WSL. */
export function readRepackLayout(
  repoPath: string,
  answer: string
): RepackLayout | { refusal: 'failed' | 'protected' } {
  const [rawGitDir = '', rawCommonDir = '', rawObjectsDir = '', shallowFlag = ''] = answer
    .trim()
    .split(/\r?\n/)
  if (!rawGitDir || !rawCommonDir || !rawObjectsDir) {
    return { refusal: 'failed' }
  }
  if (
    !/^(?:true|false)$/.test(shallowFlag.trim()) ||
    !isDefaultObjectsPath(rawCommonDir.trim(), rawObjectsDir.trim())
  ) {
    return { refusal: 'protected' }
  }
  const pinnedGitDir = rawGitDir.trim()
  const commonDir = resolveCommonDirPath(repoPath, rawCommonDir.trim(), undefined)
  const hostGitDir = resolveCommonDirPath(repoPath, pinnedGitDir, undefined)
  if (
    isWslUncPath(pinnedGitDir) ||
    isWslUncPath(commonDir) ||
    isWslUncPath(hostGitDir) ||
    wslDistroForPath(commonDir) ||
    wslDistroForPath(hostGitDir)
  ) {
    return { refusal: 'protected' }
  }
  return { pinnedGitDir, commonDir, hostGitDir, isShallow: shallowFlag.trim() === 'true' }
}
