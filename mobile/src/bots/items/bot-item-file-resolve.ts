import {
  terminalArtifactPathResolve,
  type MobileFilePreviewRpcSender
} from '../../files/preview/mobile-file-preview-operations'

export type BotFolderFile =
  | { kind: 'file'; worktreeId: string; relativePath: string }
  /** `otherWorkspace`: outside every bot folder, in a workspace the phone can browse. */
  | { kind: 'missing' | 'directory' | 'otherWorkspace' | 'outside' | 'failed' }

export type BotItemHostFile =
  | { kind: 'file'; worktreeId: string; relativePath: string }
  | {
      kind: 'grant'
      worktreeId: string
      absolutePath: string
      grantId: string
      readOnly?: true
    }
  | { kind: 'missing' }
  | { kind: 'directory' }
  | { kind: 'failed'; message?: string }

const RAW_TRANSPORT_DETAIL_PATTERN =
  /\n|\bat \S+ \(|\(node:|\b[a-z]+_(error|not_found|failed)\b|\b[a-z]+\.[a-zA-Z]+\b/

function cleanHostRefusalMessage(message: string | undefined): string | undefined {
  const trimmed = message?.trim() ?? ''
  return !trimmed || RAW_TRANSPORT_DETAIL_PATTERN.test(trimmed) || trimmed.length > 160
    ? undefined
    : trimmed
}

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
  if (exists !== true) {
    return { kind: 'missing' }
  }
  if (isDirectory === true || !relativePath) {
    return { kind: 'directory' }
  }
  return botFolders.has(worktree)
    ? { kind: 'file', worktreeId: worktree, relativePath }
    : { kind: 'otherWorkspace' }
}

/** Resolves a host path from an owner item comment or description, minting a `terminalArtifact`
 *  grant when the file lives outside registered workspaces. */
export async function resolveBotItemHostFile(
  client: MobileFilePreviewRpcSender,
  worktreeId: string,
  pathText: string
): Promise<BotItemHostFile> {
  let result: Record<string, unknown>
  try {
    const response = await terminalArtifactPathResolve.request(
      client,
      {
        worktree: `id:${worktreeId}`,
        pathText,
        crossWorkspace: true
      },
      { timeoutMs: 10_000 }
    )
    if (!response.ok) {
      return { kind: 'failed', message: cleanHostRefusalMessage(response.error.message) }
    }
    if (!isRecord(response.result)) {
      return { kind: 'failed' }
    }
    result = response.result
  } catch {
    return { kind: 'failed' }
  }
  const { worktree, relativePath, exists, isDirectory, openTarget } = result
  if (exists !== true) {
    return { kind: 'missing' }
  }
  if (isDirectory === true) {
    return { kind: 'directory' }
  }
  const resolvedWorktreeId =
    typeof worktree === 'string' && worktree.trim().length > 0 ? worktree.trim() : worktreeId
  if (isRecord(openTarget)) {
    if (
      openTarget.kind === 'absolute-file' &&
      typeof openTarget.absolutePath === 'string' &&
      typeof openTarget.grantId === 'string'
    ) {
      return {
        kind: 'grant',
        worktreeId: resolvedWorktreeId,
        absolutePath: openTarget.absolutePath,
        grantId: openTarget.grantId,
        ...(openTarget.readOnly === true ? { readOnly: true as const } : {})
      }
    }
    if (openTarget.kind === 'worktree-file' && typeof openTarget.relativePath === 'string') {
      return openTarget.relativePath
        ? { kind: 'file', worktreeId: resolvedWorktreeId, relativePath: openTarget.relativePath }
        : { kind: 'directory' }
    }
    if (openTarget.kind === 'unsupported' && typeof openTarget.reason === 'string') {
      return { kind: 'failed', message: cleanHostRefusalMessage(openTarget.reason) }
    }
  }
  if (typeof relativePath === 'string' && relativePath.length > 0) {
    return { kind: 'file', worktreeId: resolvedWorktreeId, relativePath }
  }
  return { kind: 'failed' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
