import { readFile, stat } from 'node:fs/promises'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { listLfsFilteredPaths, readLfsFilterConfig } from './git-checkpoint-lfs-filters'
import type { ReplacedFile } from './git-checkpoint-raw-backup'

/** How many cells of a notebook have output. Quotes inside a cell's own text are escaped. */
async function countCellsWithOutput(filePath: string): Promise<number> {
  // Reading a FIFO behind a restored link would never return.
  if (!(await stat(filePath)).isFile()) {
    throw new Error(`Notebook is not a regular file: ${filePath}`)
  }
  const text = await readFile(filePath, 'latin1')
  return text.match(/"outputs"\s*:\s*\[\s*[^\s\]]/g)?.length ?? 0
}

/**
 * Whether a notebook came back with fewer outputs because a Git filter such as nbstripout kept them
 * out of the checkpoint. Throws when it can't tell.
 */
export async function lostNotebookOutputs(
  target: CheckpointGitTarget,
  replacedFiles: readonly ReplacedFile[]
): Promise<boolean> {
  const notebooks = replacedFiles.filter(({ relPath }) => /\.ipynb$/i.test(relPath))
  for (const cwd of new Set(notebooks.map(({ baseDir }) => baseDir))) {
    const repo = { ...target, cwd }
    const { nonLfsFilters } = await readLfsFilterConfig(repo)
    const inRepo = notebooks.filter(({ baseDir }) => baseDir === cwd)
    const paths = inRepo.map(({ relPath }) => relPath)
    const filtered = await listLfsFilteredPaths(repo, paths, [...nonLfsFilters])
    for (const { relPath, hostPath, backupPath } of inRepo) {
      if (
        filtered.has(relPath) &&
        (await countCellsWithOutput(hostPath)) < (await countCellsWithOutput(backupPath))
      ) {
        return true
      }
    }
  }
  return false
}
