import { constants } from 'node:fs'
import { access, opendir, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import type { ClaudeConfigFolderProblem } from '../../../shared/agent-accounts/claude/claude-config-dirs'

/** Never create a chosen folder: an empty one would quietly run without the user's setup. */
export async function checkClaudeConfigFolder(
  dir: string
): Promise<ClaudeConfigFolderProblem | null> {
  try {
    if (!(await stat(dir)).isDirectory()) {
      return 'not-folder'
    }
    // Check search (execute) permission on POSIX too; mode 0400 passes opendir/read but blocks traversal.
    await access(dir, constants.R_OK | constants.X_OK)
    const handle = await opendir(dir)
    try {
      // Bun opens the directory lazily on the first read, not in opendir().
      await handle.read()
    } finally {
      await handle.close()
    }
    return null
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'missing' : 'unreadable'
  }
}

export function claudeConfigFolderProblemMessage(
  dir: string,
  problem: ClaudeConfigFolderProblem
): string {
  switch (problem) {
    case 'missing':
      return `Folder not found: ${dir}`
    case 'not-folder':
      return `Not a folder: ${dir}`
    case 'unreadable':
      return `Can't read folder: ${dir}`
  }
}
