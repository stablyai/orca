import {
  statMobileMediaTarget,
  type MobileMediaDownloadTarget,
  type MobileMediaStat
} from '../media/mobile-file-media-download'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'

// Same ceiling as desktop document previews; the whole page is held in memory to render it.
export const MOBILE_HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024
// Single-read cap (matches MOBILE_FILE_READ_MAX_BYTES); smaller pages keep files.read so editing stays on.
const MOBILE_HTML_SINGLE_READ_MAX_BYTES = 512 * 1024

// Session tabs re-read on every visit; unchanged pages need not cross the link again. Holds at most the cap.
const recentPages = new Map<
  string,
  { client: MobileFilePreviewRpcSender; stat: MobileMediaStat; content: string }
>()

/** The cached page content if this client read it and the stat still matches. */
export function cachedHtmlPageContent(
  key: string,
  client: MobileFilePreviewRpcSender,
  stat: MobileMediaStat
): string | null {
  const page = recentPages.get(key)
  // Worktree ids can repeat across hosts, so a page counts only for the client that read it.
  return page?.client === client &&
    page.stat.size === stat.size &&
    page.stat.mtime === stat.mtime &&
    page.stat.ctime === stat.ctime
    ? page.content
    : null
}

export function recentHtmlPageKey(target: MobileMediaDownloadTarget): string {
  return 'artifact' in target
    ? `artifact:${target.artifact.worktreeId}:${target.artifact.absolutePath}`
    : `worktree:${target.worktreeId}:${target.relativePath}`
}

export function rememberHtmlPage(
  key: string,
  client: MobileFilePreviewRpcSender,
  stat: MobileMediaStat,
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

/** Whether this client cached the page and a fresh stat shows it still past the single read, within the preview cap. */
export async function isCachedHtmlPagePastSingleRead(
  client: MobileFilePreviewRpcSender,
  target: MobileMediaDownloadTarget,
  isCurrent?: () => boolean
): Promise<boolean> {
  const key = recentHtmlPageKey(target)
  const page = recentPages.get(key)
  if (page?.client !== client) {
    return false
  }
  try {
    const { stat } = await statMobileMediaTarget(client, target, {
      failWhenDisconnected: true,
      timeoutMs: 30_000
    })
    const needsChunks =
      !stat.isDirectory &&
      stat.size > MOBILE_HTML_SINGLE_READ_MAX_BYTES &&
      stat.size <= MOBILE_HTML_PREVIEW_MAX_BYTES
    // Only the chunk read replaces an entry, so one it no longer serves would cost every open this stat.
    if (!needsChunks && recentPages.get(key) === page) {
      recentPages.delete(key)
    }
    return needsChunks && isCurrent?.() !== false
  } catch {
    // The single read reports any real failure, including a stale grant it can renew.
    return false
  }
}
