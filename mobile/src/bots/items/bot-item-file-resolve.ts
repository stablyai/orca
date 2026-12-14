import {
  terminalArtifactPathResolve,
  type MobileFilePreviewRpcSender
} from '../../files/preview/mobile-file-preview-operations'

export type BotFolderFile =
  | { kind: 'file'; worktreeId: string; relativePath: string }
  /** `otherWorkspace`: outside every bot folder, in a workspace the phone can browse. */
  | { kind: 'missing' | 'directory' | 'otherWorkspace' | 'outside' | 'failed' }

/** Where the host puts an absolute path: in one of `botFolders`, or outside them all.
 *  `existenceOnly` keeps the host from minting a read grant for it (hosts before it strip the flag). */
export async function resolveBotFolderFile(
  client: MobileFilePreviewRpcSender,
  worktreeId: string,
  absolutePath: string,
  botFolders: ReadonlySet<string>
): Promise<BotFolderFile> {
  let result: Record<string, unknown>
  try {
    const response = await terminalArtifactPathResolve.request(
      client,
      {
        worktree: `id:${worktreeId}`,
        pathText: absolutePath,
        crossWorkspace: true,
        existenceOnly: true
      },
      { timeoutMs: 10_000 }
    )
    if (!response.ok || !isRecord(response.result)) {
      return { kind: 'failed' }
    }
    result = response.result
  } catch {
    return { kind: 'failed' }
  }
  const { worktree, relativePath, exists, isDirectory } = result
  if (typeof worktree !== 'string' || typeof relativePath !== 'string') {
    return { kind: 'outside' }
  }
  if (!botFolders.has(worktree)) {
    return { kind: 'otherWorkspace' }
  }
  if (exists !== true) {
    return { kind: 'missing' }
  }
  return isDirectory === true || !relativePath
    ? { kind: 'directory' }
    : { kind: 'file', worktreeId: worktree, relativePath }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
