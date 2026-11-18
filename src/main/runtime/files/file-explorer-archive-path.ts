// Archiving a workspace folder (Orca Cloud file explorer): its real path, under the same
// containment as chunk reads. Kept beside the reads it mirrors, outside the shared read class.
import type { RuntimeFileCommandHost } from './file-command-host'
import { requireLocalRuntimeFileRoute, resolveFileExplorerPath } from './file-target'
import { resolveRuntimeAuthorizedPath } from './chat-scratch-file-root'

export async function resolveFileExplorerArchivePath(
  host: Pick<RuntimeFileCommandHost, 'requireStore' | 'resolveRuntimeFileTarget'>,
  worktreeSelector: string,
  relativePath: string
): Promise<string> {
  const target = await resolveFileExplorerPath(host, worktreeSelector, relativePath)
  requireLocalRuntimeFileRoute(target)
  return resolveRuntimeAuthorizedPath(target.path, host.requireStore())
}
