import { spawnBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-spawn'
import { stopBundledRipgrep } from '../../../ripgrep/bundled-ripgrep-stop'
import { resolveBundledRipgrepWslRouting } from '../../../ripgrep/bundled-ripgrep-wsl-routing'
import { toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import {
  collectMarkdownDocuments,
  markdownDocumentListingArgs,
  resolveLinkedWorktreeExcludeFile,
  startMarkdownDocumentListingDeadline
} from '../../../../shared/file-listing/node-markdown-document-listing'
import { isRipgrepSpawnCwdUsable } from '../../../../shared/ripgrep/ripgrep-process-availability'
import type { MarkdownDocument } from '../../../../shared/file-listing/file-document'

export async function listMarkdownDocuments(
  rootPath: string,
  options: { wslDistro?: string; signal?: AbortSignal } = {}
): Promise<MarkdownDocument[]> {
  options.signal?.throwIfAborted()
  const deadline = startMarkdownDocumentListingDeadline()
  const { wslDistro, wslDistroForOutput: distro } = resolveBundledRipgrepWslRouting(
    rootPath,
    options.wslDistro
  )
  const excludeFile = await resolveLinkedWorktreeExcludeFile(
    rootPath,
    deadline.signal,
    options.signal
  )
  options.signal?.throwIfAborted()
  // rg inside WSL probes a drive path's mount first and quits when it is missing, so it gets the distro's spelling.
  const ignoreFile = distro && excludeFile ? toLinuxPath(excludeFile) : excludeFile
  try {
    const child = spawnBundledRipgrep(markdownDocumentListingArgs(ignoreFile), {
      cwd: rootPath,
      wslDistro,
      wslDistroForOutput: distro,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return await collectMarkdownDocuments(child, rootPath, Boolean(distro), options.signal, {
      allowPartialListing: true,
      stopProcess: () => stopBundledRipgrep(child, Boolean(distro)),
      timeoutMs: deadline.remainingMs()
    })
  } catch (error) {
    // Why: a missing root has no documents, however rg reported it (spawn ENOENT, exit 2, or a mid-walk delete).
    if (!(await isRipgrepSpawnCwdUsable(rootPath))) {
      return []
    }
    throw error
  }
}
