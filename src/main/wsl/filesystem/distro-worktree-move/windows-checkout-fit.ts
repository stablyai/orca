/** Whether Git for Windows can check out the files of an index into a folder. */
import { win32 } from 'node:path'
import { escapeWindowsDeviceName } from '../../../../shared/browser/downloads/browser-download-filename'
import type { DistroWorktreeMoveBlocker } from '../../../../shared/wsl-move/distro-worktree-move-types'

export type IndexEntry = { tag: string; mode: string; path: string }

// Windows limits without `core.longpaths`: a file's path, and a folder's with room for a short name.
const MAX_FILE_PATH = 259
const MAX_FOLDER_PATH = 247

/** Rows of `git ls-files -v -s -z`: `<tag> <mode> <object> <stage>\t<path>`. */
export function parseIndexEntries(output: string): IndexEntry[] {
  return output
    .split('\0')
    .filter(Boolean)
    .map((row) => {
      const tab = row.indexOf('\t')
      const [tag, mode] = row.slice(0, tab).split(' ')
      if (tab === -1 || !tag || !mode) {
        throw new Error('distro_worktree_index_unreadable')
      }
      return { tag, mode, path: row.slice(tab + 1) }
    })
}

function isNameAllowed(name: string): boolean {
  return (
    // oxlint-disable-next-line no-control-regex -- Windows forbids control characters in names.
    !/[<>:"|?*\\\u0000-\u001f]|[. ]$/.test(name) && escapeWindowsDeviceName(name, 'win32') === name
  )
}

export function findCheckoutProblem(
  entries: readonly IndexEntry[],
  targetPath: string,
  git: { longPaths: boolean; symlinks: boolean; fileModes: boolean }
): DistroWorktreeMoveBlocker | null {
  // Every file and folder once, by its lower-case spelling.
  const spellings = new Map<string, string>()
  for (const { mode, path } of entries) {
    if (mode === '160000') {
      return { kind: 'submodules' }
    }
    if (mode === '120000' && !git.symlinks) {
      return { kind: 'symlinks', path }
    }
    if (mode === '100755' && git.fileModes) {
      return { kind: 'executable-file', path }
    }
    const names = path.split('/')
    if (!names.every(isNameAllowed)) {
      return { kind: 'name-not-allowed', path }
    }
    for (let depth = names.length; depth > 0; depth -= 1) {
      const part = names.slice(0, depth).join('/')
      const known = spellings.get(part.toLowerCase())
      if (known === part) {
        break
      }
      if (known !== undefined) {
        return { kind: 'names-differ-by-case', paths: [known, part] }
      }
      spellings.set(part.toLowerCase(), part)
    }
    const file = win32.join(targetPath, ...names)
    if (
      !git.longPaths &&
      (file.length > MAX_FILE_PATH || win32.dirname(file).length > MAX_FOLDER_PATH)
    ) {
      return { kind: 'path-too-long', path: file }
    }
  }
  return null
}
