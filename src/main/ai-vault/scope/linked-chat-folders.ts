import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { historyPathClaimed } from '#shared/ai-vault/scanning/ai-vault-prior-worktree-paths'
import { checkMovedPath } from './moved-folder-reach'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import {
  isPathInsideOrEqual,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '#shared/file-access/windows-path-access'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { sessionSearchScopeCatalog } from '../../ai-vault-search/scope/session-search-scope-catalog'
import { registeredSessionRoots } from '../../persistence/loading-store/worktree-metadata/session-history-claimed-paths'
import { distroKeptStopped } from '../../git/worktrees/catalog/worktree-stopped-distro'

/** One snapshot per search or launch. Only explicit links attest to a native move. */
export function linkedChatFolders() {
  const catalog = sessionSearchScopeCatalog()
  if (!catalog || catalog.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return
  }
  const links: { from: string; to: string | null }[] = []
  let roots: Set<string> | undefined
  for (const [id, meta] of Object.entries(catalog.worktreeMeta)) {
    if (!meta.linkedSessionPaths?.length) {
      continue
    }
    const target = splitWorktreeIdForFilesystem(id)
    const repo = catalog.repos.find((row) => row.id === target?.repoId)
    roots ??= registeredSessionRoots(catalog)
    for (const from of meta.linkedSessionPaths) {
      const valid =
        !meta.isArchived && repo && isGitRepoKind(repo) && !historyPathClaimed(roots, from)
      links.push({ from, to: valid && target ? target.worktreePath : null })
    }
  }
  if (!links.length) {
    return
  }
  const checked = new Map<string, Promise<string | null>>()
  return (cwd: string) => {
    const path = stripWin32LongPathPrefix(cwd)
    const matches = links.filter((link) => isPathInsideOrEqual(link.from, path))
    if (!matches.length) {
      return undefined
    }
    const [{ from, to }] = matches
    if (!to || matches.length !== 1 || !isAbsolute(to)) {
      return null
    }
    const suffix = relativePathInsideRoot(from, path)
    if (suffix === null) {
      return null
    }
    let check = checked.get(path)
    if (!check) {
      check = currentFolder(from, resolve(to), suffix)
      checked.set(path, check)
    }
    return check
  }
}

// Never follow a recreated old path or a subfolder that points outside the checkout.
async function currentFolder(from: string, root: string, suffix: string): Promise<string | null> {
  const destination = resolve(root, suffix)
  if (!isPathInsideOrEqual(root, destination) || !(await missing(from))) {
    return null
  }
  const checkout = await checkMovedPath(root, 'checkout', async (path) => {
    if (await distroKeptStopped(path)) {
      return false
    }
    const git = await stat(join(path, '.git'))
    return git.isFile() || git.isDirectory()
  })
  if (!checkout) {
    return null
  }
  if (!suffix || (await missing(destination))) {
    return root
  }
  const inside = await checkMovedPath(destination, `inside ${root}`, async (path) =>
    isPathInsideOrEqual(await realpath(root), await realpath(path))
  )
  return inside ? destination : null
}

function missing(path: string): Promise<boolean> {
  return checkMovedPath(path, 'missing', async (value) => {
    if (await distroKeptStopped(value)) {
      return false
    }
    try {
      await lstat(value)
      return false
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'ENOENT'
    }
  })
}
