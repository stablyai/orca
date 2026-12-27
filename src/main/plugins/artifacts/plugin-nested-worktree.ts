import { lstat, readFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { parseGitdirMarkerPayload } from '../../../shared/git/metadata/gitdir-marker-payload'

type PluginSubfolder = {
  root: string
  dir: string
  /** The files the manifest names, lowercased and `/`-separated. */
  manifestPaths: ReadonlySet<string>
}

export function holdsManifestFile({ root, dir, manifestPaths }: PluginSubfolder): boolean {
  const prefix = `${relative(root, dir).replaceAll('\\', '/').toLowerCase()}/`
  return [...manifestPaths].some((path) => path.startsWith(prefix))
}

async function isRegularFile(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null))?.isFile() === true
}

async function isLinkedWorktree(dir: string): Promise<boolean> {
  const marker = join(dir, '.git')
  if (!(await isRegularFile(marker))) {
    return false
  }
  const gitdir = parseGitdirMarkerPayload(await readFile(marker, 'utf8').catch(() => ''))
  if (!gitdir || !/[\\/]worktrees[\\/][^\\/]+[\\/]?$/.test(gitdir)) {
    return false
  }
  // Why: a submodule at `worktrees/<name>` has the same gitdir shape, but a config of its own.
  return !(await isRegularFile(join(resolve(dir, gitdir), 'config')))
}

/** A linked worktree kept in a dev folder; one holding a manifest file is plugin content. */
export async function isNestedWorktree(folder: PluginSubfolder): Promise<boolean> {
  if (holdsManifestFile(folder) || !(await isLinkedWorktree(folder.dir))) {
    return false
  }
  // Why: plugin content refuses links, and a link to a worktree is still a link.
  const entry = await lstat(folder.dir).catch(() => null)
  return entry?.isDirectory() === true
}
