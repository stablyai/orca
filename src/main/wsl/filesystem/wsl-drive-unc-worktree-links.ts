/**
 * D1c's worktree links: WSL Git wrote a linked worktree's links as `/mnt/<x>/…`, which Git for
 * Windows can't follow once the project opens at its drive path. The run plans each rewrite to the
 * same folder's drive path, only for a live drive folder whose `.git` points back at its record;
 * the startup applies them after the profile commit, never over a link that changed since.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { toWindowsWslDrivePath } from '../../../shared/file-access/wsl-paths'
import type { WslDriveUncWorktreeLink } from '../../../shared/wsl-move/wsl-drive-unc-conversion-types'
import {
  checkWslAuthoredWorktreeRecords,
  type WslDriveProjectRepairDeps
} from './wsl-drive-project-worktree-repair'

// Git for Windows writes drive links with forward slashes.
const gitPath = (path: string): string => path.replace(/\\/g, '/')

/** `untranslatable`: WSL-written worktrees with no live drive folder pointing back at the repo. */
export async function planWslDriveUncWorktreeLinks(
  deps: Pick<WslDriveProjectRepairDeps, 'runWindowsGit' | 'readWorktreeRecords' | 'checkFolder'>,
  repoPath: string
): Promise<{ links: WslDriveUncWorktreeLink[]; untranslatable: string[] }> {
  const commonDir = win32.resolve(
    repoPath,
    (await deps.runWindowsGit(['rev-parse', '--git-common-dir'], repoPath)).trim()
  )
  const { reachable, blocked } = await checkWslAuthoredWorktreeRecords(deps, commonDir)
  const links = reachable.flatMap(({ entry, link, drivePath, backlink }) => {
    const record: WslDriveUncWorktreeLink = {
      kind: 'record',
      file: join(entry, 'gitdir'),
      from: link,
      to: `${gitPath(drivePath)}/.git`
    }
    // A relative or drive `.git` link already resolves for Git for Windows.
    return toWindowsWslDrivePath(backlink)
      ? [
          record,
          {
            kind: 'worktree' as const,
            file: win32.join(drivePath, '.git'),
            from: backlink,
            to: gitPath(entry)
          }
        ]
      : [record]
  })
  return { links, untranslatable: blocked.map((record) => record.path) }
}

function linkIn(kind: WslDriveUncWorktreeLink['kind'], text: string): string {
  return kind === 'record' ? text.trim() : (/^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? '')
}

/** Idempotent; a link that is gone or changed since the plan is left alone. */
export async function applyWslDriveUncWorktreeLinks(
  links: readonly WslDriveUncWorktreeLink[]
): Promise<void> {
  for (const link of links) {
    let text: string
    try {
      text = await readFile(link.file, 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        continue
      }
      throw error
    }
    const current = linkIn(link.kind, text)
    if (current === link.to) {
      continue
    }
    if (current !== link.from) {
      console.warn('[wsl-drive-unc] Left a worktree link that changed since the check:', link.file)
      continue
    }
    await writeFile(link.file, link.kind === 'record' ? `${link.to}\n` : `gitdir: ${link.to}\n`)
  }
}
