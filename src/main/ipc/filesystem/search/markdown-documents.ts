import { realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import { stopBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-stop'
import { resolveBundledRipgrepWslRouting } from '../../../ripgrep/bundled-ripgrep-wsl-routing'
import {
  collectMarkdownDocuments,
  MARKDOWN_DOCUMENT_LISTING_ARGS
} from '../../../../shared/file-listing/node-markdown-document-listing'
import {
  buildExcludePathPrefixes,
  buildExcludePathPrefixGlobs
} from '../../../../shared/quick-open/quick-open-filter'
import { isRipgrepSpawnCwdUsable } from '../../../../shared/ripgrep/ripgrep-process-availability'
import type { MarkdownDocument } from '../../../../shared/file-listing/file-document'
import { hostHomes } from '../watcher-process/root-paths/macos-protected-watch-exclusions'

/** A home-rooted scan must not walk ~/Library: it holds app data and online-only cloud files. */
async function macosLibraryExcludeGlobs(rootPath: string): Promise<string[]> {
  if (process.platform !== 'darwin') {
    return []
  }
  const canonicalPath = (path: string): Promise<string | null> => realpath(path).catch(() => null)
  const [root, ...libraries] = await Promise.all(
    [rootPath, ...hostHomes().map((home) => join(home, 'Library'))].map(canonicalPath)
  )
  return root ? buildExcludePathPrefixGlobs(buildExcludePathPrefixes(root, libraries)) : []
}

export async function listMarkdownDocuments(
  rootPath: string,
  options: { wslDistro?: string; signal?: AbortSignal } = {}
): Promise<MarkdownDocument[]> {
  options.signal?.throwIfAborted()
  const { wslDistro, wslDistroForOutput: distro } = resolveBundledRipgrepWslRouting(
    rootPath,
    options.wslDistro
  )
  const libraryExcludeGlobs = await macosLibraryExcludeGlobs(rootPath)
  options.signal?.throwIfAborted()
  try {
    const child = spawnBundledRipgrep([...MARKDOWN_DOCUMENT_LISTING_ARGS, ...libraryExcludeGlobs], {
      cwd: rootPath,
      wslDistro,
      wslDistroForOutput: distro,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return await collectMarkdownDocuments(child, rootPath, Boolean(distro), options.signal, {
      allowPartialListing: true,
      stopProcess: () => stopBundledRipgrep(child, Boolean(distro))
    })
  } catch (error) {
    // Why: a missing root has no documents, however rg reported it (spawn ENOENT, exit 2, or a mid-walk delete).
    if (!(await isRipgrepSpawnCwdUsable(rootPath))) {
      return []
    }
    throw error
  }
}
