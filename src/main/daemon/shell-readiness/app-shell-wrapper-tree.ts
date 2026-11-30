import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { writeShellWrapperFilesAsync } from '../../pty/shell-startup/shell-wrapper-file-writer'
import {
  buildDaemonShellReadyWrapperFiles,
  getDaemonShellReadyWrapperPaths,
  getShellWrapperContractPath,
  SHELL_WRAPPER_CONTRACT
} from './daemon-shell-ready-wrapper-fileset'
import { getShellReadyWrapperBaseDir, getShellReadyWrapperRoot } from './shell-ready'

// Why: a daemon outlives app updates, so the app writes its own wrappers and names them per spawn.
// Both sides use node:fs/promises here, so the spawn path itself does no filesystem work.

let preparedAppTree: { root: string; prepared: Promise<string | null> } | null = null

/** App side: write this build's wrapper tree once per root and return the root to send, or null. */
export function prepareAppShellWrapperRoot(): Promise<string | null> {
  if (process.platform === 'win32') {
    return Promise.resolve(null)
  }
  const root = getShellReadyWrapperRoot()
  // A failed write is kept, not retried per spawn; the daemon then uses its own wrappers.
  if (preparedAppTree?.root !== root) {
    preparedAppTree = { root, prepared: writeAppTree(root) }
  }
  return preparedAppTree.prepared
}

async function writeAppTree(root: string): Promise<string | null> {
  if ((await checkTree(root)) !== null) {
    return root
  }
  const written = await writeShellWrapperFilesAsync(
    buildDaemonShellReadyWrapperFiles(root),
    '[daemon/shell-ready]'
  )
  return written ? checkTree(root) : null
}

const VALIDATED_TREES_MAX = 8
const validatedTrees = new Map<string, { identity: string; root: string | null }>()

/**
 * Daemon side, in createOrAttach admission: the app's tree as the real path a shell may source, or
 * null for the daemon's own. Cached by the identity of the tree's files.
 */
export async function validateAppShellWrapperRoot(root: unknown): Promise<string | null> {
  if (process.platform === 'win32' || typeof root !== 'string' || !isAbsolute(root)) {
    return null
  }
  try {
    const identity = await treeIdentity(root)
    const cached = validatedTrees.get(root)
    if (cached?.identity === identity) {
      return cached.root
    }
    const validated = await checkTree(root)
    validatedTrees.delete(root)
    validatedTrees.set(root, { identity, root: validated })
    if (validatedTrees.size > VALIDATED_TREES_MAX) {
      validatedTrees.delete(validatedTrees.keys().next().value!)
    }
    return validated
  } catch {
    return null
  }
}

/** Resolved base/root plus every wrapper file's inode, size and mtime: symlink swaps or edits are noticed. */
async function treeIdentity(root: string): Promise<string> {
  const [realBase, realRoot, ...entries] = await Promise.all([
    realpath(getShellReadyWrapperBaseDir()),
    realpath(root),
    ...getDaemonShellReadyWrapperPaths(root).map((path) => lstat(path))
  ])
  return `${realBase}\0${realRoot}|${entries
    .map((entry) => `${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeMs}`)
    .join('|')}`
}

function insideDir(dir: string, path: string): boolean {
  const inside = relative(dir, path)
  return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)
}

// Symlinks are resolved first: what the shell sources must really live in this profile's wrapper dir.
async function checkTree(root: string): Promise<string | null> {
  try {
    const realBase = await realpath(getShellReadyWrapperBaseDir())
    const realRoot = await realpath(root)
    if (!insideDir(realBase, realRoot)) {
      return null
    }
    for (const path of getDaemonShellReadyWrapperPaths(realRoot)) {
      const entry = await lstat(path)
      if (!entry.isFile() || entry.size === 0 || !insideDir(realRoot, await realpath(path))) {
        return null
      }
    }
    // Size first: a wrong-sized contract is rejected without reading it.
    const contractPath = getShellWrapperContractPath(realRoot)
    if ((await lstat(contractPath)).size !== Buffer.byteLength(SHELL_WRAPPER_CONTRACT)) {
      return null
    }
    return (await readFile(contractPath, 'utf8')) === SHELL_WRAPPER_CONTRACT ? realRoot : null
  } catch {
    return null
  }
}
