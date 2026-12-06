import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  hasRelocatingGitEnv,
  resolveGitCommonDir,
  resolveGitDir
} from '../../git/source-control/resolve-git-dir'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'

async function statSignature(targetPath: string, useLstat = false): Promise<string | null> {
  try {
    const info = useLstat ? await lstat(targetPath) : await stat(targetPath)
    return `${info.dev}:${info.ino}:${info.nlink}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return 'absent'
    }
    return null
  }
}

/**
 * Lightweight fence over `<commonDir>/worktrees` and one target's admin files (`locked`, `gitdir`,
 * `HEAD`). Returns null when the fence cannot be certified (WSL, relocating Git env, missing admin
 * files) so callers fail safe to a fresh worktree listing.
 */
export async function captureWorktreeGraphMutationFence(
  repoPath: string,
  worktreePath: string,
  options: { wslDistro?: string } = {}
): Promise<string | null> {
  if (
    hasRelocatingGitEnv() ||
    options.wslDistro ||
    parseWslPath(repoPath) ||
    parseWslPath(worktreePath)
  ) {
    return null
  }
  try {
    const rawTargetAdminDir = await resolveGitDir(worktreePath, options)
    const rawCommonDir = await resolveGitCommonDir(rawTargetAdminDir)
    const [commonDir, targetAdminDir] = await Promise.all([
      realpath(rawCommonDir),
      realpath(rawTargetAdminDir)
    ])
    const worktreesAdminDir = join(commonDir, 'worktrees')
    const [worktreesDirSig, entries, targetDirSig, lockedSig, gitdirText, headText] =
      await Promise.all([
        statSignature(worktreesAdminDir),
        readdir(worktreesAdminDir),
        statSignature(targetAdminDir),
        statSignature(join(targetAdminDir, 'locked'), true),
        readFile(join(targetAdminDir, 'gitdir'), 'utf8'),
        readFile(join(targetAdminDir, 'HEAD'), 'utf8')
      ])
    if (
      !worktreesDirSig ||
      worktreesDirSig === 'absent' ||
      !targetDirSig ||
      targetDirSig === 'absent' ||
      !lockedSig
    ) {
      return null
    }
    entries.sort()
    return [
      commonDir,
      targetAdminDir,
      worktreesDirSig,
      String(entries.length),
      entries.join('\0'),
      targetDirSig,
      lockedSig,
      gitdirText,
      headText
    ].join('\n\0')
  } catch {
    return null
  }
}
