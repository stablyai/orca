import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import { stopBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-stop'
import { resolveBundledRipgrepWslRouting } from '../../../ripgrep/bundled-ripgrep-wsl-routing'
import {
  collectMarkdownDocuments,
  MARKDOWN_DOCUMENT_LISTING_ARGS
} from '../../../../shared/file-listing/node-markdown-document-listing'
import { isRipgrepSpawnCwdUsable } from '../../../../shared/ripgrep/ripgrep-process-availability'
import type { MarkdownDocument } from '../../../../shared/file-listing/file-document'
import { markdownDirectoryExclusions } from '../../../../shared/file-listing/markdown-directory-exclusions'

export async function listMarkdownDocuments(
  rootPath: string,
  options: { wslDistro?: string; signal?: AbortSignal } = {}
): Promise<MarkdownDocument[]> {
  options.signal?.throwIfAborted()
  const { wslDistro, wslDistroForOutput: distro } = resolveBundledRipgrepWslRouting(
    rootPath,
    options.wslDistro
  )
  try {
    const args = MARKDOWN_DOCUMENT_LISTING_ARGS.slice()
    for (const name of markdownDirectoryExclusions(process.env.ORCA_MARKDOWN_EXCLUDE_DIRS)) {
      args.splice(-1, 0, '--glob', `!**/${name}/`)
    }
    const child = spawnBundledRipgrep(args, {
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
