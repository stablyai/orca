import {
  statRead,
  terminalArtifactStatRead,
  type MobileMediaDownloadTarget
} from '../media/mobile-file-media-download'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource,
  type TerminalArtifactRetryOptions
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import { classifyMobileArtifact } from './mobile-artifact-kind'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import type { MobileFilePreviewResult } from './mobile-file-preview-response'

// Same ceiling as desktop document previews; the whole page is held in memory to render it.
export const MOBILE_HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024
// Single-read cap (matches MOBILE_FILE_READ_MAX_BYTES); smaller pages reopen via files.read so editing stays on.
const MOBILE_HTML_SINGLE_READ_MAX_BYTES = 512 * 1024

export type MobileHtmlPageStat = { size: number; mtime: number; ctime?: number }

// Session tabs re-read on every visit; unchanged pages need not cross the link again. Holds at most the cap.
const recentPages = new Map<
  string,
  { client: MobileFilePreviewRpcSender; stat: MobileHtmlPageStat; content: string }
>()

export function sameHtmlPageStat(a: MobileHtmlPageStat, b: MobileHtmlPageStat): boolean {
  return a.size === b.size && a.mtime === b.mtime && a.ctime === b.ctime
}

export function recentHtmlPageKey(target: MobileMediaDownloadTarget): string {
  return 'artifact' in target
    ? `artifact:${target.artifact.worktreeId}:${target.artifact.absolutePath}`
    : `worktree:${target.worktreeId}:${target.relativePath}`
}

export function getRecentHtmlPage(key: string) {
  return recentPages.get(key)
}

export function rememberHtmlPage(
  key: string,
  client: MobileFilePreviewRpcSender,
  stat: MobileHtmlPageStat,
  content: string
): void {
  recentPages.delete(key)
  recentPages.set(key, { client, stat, content })
  let held = 0
  for (const page of recentPages.values()) {
    held += page.stat.size
  }
  for (const [oldest, page] of recentPages) {
    if (held <= MOBILE_HTML_PREVIEW_MAX_BYTES) {
      break
    }
    recentPages.delete(oldest)
    held -= page.stat.size
  }
}

export function clearRecentMobileHtmlPagesForTests(): void {
  recentPages.clear()
}

/** Validate a cached large HTML page via stat alone so unchanged revisits skip the 512 KiB files.read. */
export async function readCachedMobileHtmlPageIfUnchanged(
  client: MobileFilePreviewRpcSender,
  target: MobileMediaDownloadTarget,
  options: Pick<TerminalArtifactRetryOptions, 'isCurrent'> & {
    refreshTerminalArtifactSource?: (
      source: MobileTerminalArtifactPreviewSource,
      refusal: RpcFailure['error'],
      signal?: AbortSignal
    ) => Promise<MobileTerminalArtifactPreviewSource | null>
  } = {}
): Promise<{ status: 'ready'; content: string; byteLength: number } | null> {
  const key = recentHtmlPageKey(target)
  const page = recentPages.get(key)
  if (
    !page ||
    page.client !== client ||
    page.stat.size <= MOBILE_HTML_SINGLE_READ_MAX_BYTES ||
    options.isCurrent?.() === false
  ) {
    return null
  }
  const requestOptions = { failWhenDisconnected: true, timeoutMs: 30_000 }
  let activeArtifact =
    'source' in target && target.source === 'terminalArtifact' ? target.artifact : null
  const worktreeParams =
    activeArtifact === null && 'relativePath' in target
      ? { worktree: `id:${target.worktreeId}`, relativePath: target.relativePath }
      : null
  const requestStat = () =>
    activeArtifact
      ? terminalArtifactStatRead.request(
          client,
          {
            worktree: `id:${activeArtifact.worktreeId}`,
            absolutePath: activeArtifact.absolutePath,
            grantId: activeArtifact.grantId
          },
          requestOptions
        )
      : statRead.request(client, worktreeParams!, requestOptions)
  try {
    let reply = await requestStat()
    if (!reply.ok && activeArtifact && options.refreshTerminalArtifactSource) {
      const refreshed = await options.refreshTerminalArtifactSource(activeArtifact, reply.error)
      if (refreshed && options.isCurrent?.() !== false) {
        activeArtifact = refreshed
        reply = await requestStat()
      }
    }
    const stat = activeArtifact
      ? terminalArtifactStatRead.interpret(reply)
      : statRead.interpret(reply)
    if (options.isCurrent?.() === false) {
      return null
    }
    if (
      !stat.isDirectory &&
      sameHtmlPageStat(page.stat, { size: stat.size, mtime: stat.mtime, ctime: stat.ctime })
    ) {
      rememberHtmlPage(key, client, page.stat, page.content)
      return { status: 'ready', content: page.content, byteLength: page.stat.size }
    }
  } catch {
    // Fall through to remove the stale entry and let the caller run normal files.read handling.
  }
  recentPages.delete(key)
  return null
}

/** Return a ready read-only HTML preview when the cached page passes stat validation (with grant refresh). */
export async function readCachedMobileHtmlPreviewResult(
  client: MobileFilePreviewRpcSender,
  source:
    | { source: 'worktree'; worktreeId: string; relativePath: string }
    | MobileTerminalArtifactPreviewSource,
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileFilePreviewResult | null> {
  const path = source.source === 'terminalArtifact' ? source.absolutePath : source.relativePath
  if (classifyMobileArtifact(path) !== 'html') {
    return null
  }
  const target =
    source.source === 'terminalArtifact'
      ? { source: 'terminalArtifact' as const, artifact: source }
      : { worktreeId: source.worktreeId, relativePath: source.relativePath }
  const cached = await readCachedMobileHtmlPageIfUnchanged(client, target, {
    isCurrent: options.isCurrent,
    refreshTerminalArtifactSource: async (artifact, refusal, signal) => {
      const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
        client,
        artifact,
        refusal,
        { ...options, signal }
      )
      if (refreshed && options.isCurrent?.() !== false) {
        options.onTerminalArtifactSourceRefreshed?.(refreshed)
      }
      return refreshed
    }
  })
  return cached
    ? {
        status: 'ready',
        kind: 'html',
        content: cached.content,
        truncated: false,
        byteLength: cached.byteLength,
        readOnly: true
      }
    : null
}
