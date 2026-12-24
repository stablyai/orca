import type { AiVaultLocalSessionChange } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { rm, unlink } from 'node:fs/promises'
import type { AiVaultSessionPathRemover } from './session-delete'

export type HostAiVaultSessionDeleteDeps = {
  removePath: AiVaultSessionPathRemover
  onLocalSessionDeleted?: AiVaultLocalSessionChange
  invalidateMultiHostListCache?: () => void
  invalidateBackgroundCache?: (paths: string[]) => Promise<void>
}

/** Plain-Node hosts have no Trash, so a remote delete removes the files outright. */
export const removeAiVaultSessionPathPermanently: AiVaultSessionPathRemover = (removal) =>
  removal.kind === 'directory'
    ? rm(removal.path, { recursive: true })
    : unlinkSessionFile(removal.path)

// rm can swallow ENOENT between stat and unlink. Only the winner should report freed bytes.
async function unlinkSessionFile(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (
      process.platform !== 'win32' ||
      !error ||
      typeof error !== 'object' ||
      !('code' in error) ||
      error.code !== 'EPERM'
    ) {
      throw error
    }
    // Preserve Node's read-only file handling on Windows.
    await rm(path)
  }
}

let remoteDeleteDeps: HostAiVaultSessionDeleteDeps = {
  removePath: removeAiVaultSessionPathPermanently
}

/** An Electron host swaps in its Trash and its own multi-host cache; orcad keeps the default. */
export function configureRemoteAiVaultSessionDelete(deps: HostAiVaultSessionDeleteDeps): void {
  remoteDeleteDeps = deps
}

export function getRemoteAiVaultSessionDeleteDeps(): HostAiVaultSessionDeleteDeps {
  return remoteDeleteDeps
}
