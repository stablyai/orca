import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { CheckpointGitTarget } from './git-checkpoint-env'
import { listLfsFilteredPaths, readLfsFilterConfig } from './git-checkpoint-lfs-filters'
import type { ReplacedFile } from './git-checkpoint-raw-backup'

/** How many cells of a notebook have output. Quotes inside a cell's own text are escaped. */
async function countCellsWithOutput(filePath: string): Promise<number> {
  // Reading a FIFO behind a restored link would never return.
  if (!(await stat(filePath)).isFile()) {
    throw new Error(`Notebook is not a regular file: ${filePath}`)
  }
  let count = 0
  let carried = ''
  // In parts, so a very large notebook never blocks the app.
  for await (const part of createReadStream(filePath, {
    encoding: 'latin1',
    highWaterMark: 1024 * 1024
  })) {
    const text: string = carried + part
    let counted = 0
    for (const match of text.matchAll(/"outputs"\s*:\s*\[\s*[^\s\]]/g)) {
      count += 1
      counted = match.index + match[0].length
    }
    const rest = text.slice(counted)
    const open = rest.lastIndexOf('"outputs"')
    carried =
      open !== -1 && /^"outputs"\s*(?::\s*(?:\[\s*)?)?$/.test(rest.slice(open))
        ? rest.slice(open)
        : rest.slice(-8)
  }
  return count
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
