import {
  buildDocPreviewUrl,
  hasUnsafeDocPreviewSegment,
  parseDocPreviewUrl,
  type DocPreviewFileFailure
} from '#shared/document-preview/doc-preview-scheme'
import { isHtmlFilePath } from '@/lib/files/open/local-html-file-destinations'
import type { DocPreviewGrantHandle } from '@/lib/browser/documents/doc-preview-grants'
import { isEntryDocPreviewUrl } from '@/lib/browser/documents/doc-preview-host-readiness'
import { joinPath } from '@/lib/path'
import type { DocPreviewDocument } from './doc-preview-document-actions'

/** The document the guest is showing, which a link inside the preview can move off the tab's own file. Pass the `did-navigate` URL: the page can rewrite `getURL()`. */
export function resolveCommittedDocPreviewDocument(
  tabDocument: DocPreviewDocument,
  grant: DocPreviewGrantHandle | null,
  committedUrl: string
): DocPreviewDocument {
  const target = parseDocPreviewUrl(committedUrl)
  if (
    !grant ||
    target?.grantId !== grant.grantId ||
    // The protocol serves the entry document for the preview root.
    !target.relativePath ||
    !isHtmlFilePath(target.relativePath) ||
    hasUnsafeDocPreviewSegment(target.relativePath.split('/')) ||
    target.relativePath === grant.location.entryRelativePath.replace(/\\/g, '/')
  ) {
    return tabDocument
  }
  const filePath = joinPath(grant.location.requestBase, target.relativePath)
  return {
    ...tabDocument,
    filePath,
    relativePath: tabDocument.relativePath === tabDocument.filePath ? filePath : target.relativePath
  }
}

function sanitizeDocPreviewUrl(grant: DocPreviewGrantHandle, rawUrl: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (parsed.username || parsed.password || parsed.port) {
    return null
  }
  const target = parseDocPreviewUrl(rawUrl)
  if (!target || target.grantId !== grant.grantId) {
    return null
  }
  const relativePath = target.relativePath || grant.location.entryRelativePath.replace(/\\/g, '/')
  if (!relativePath || hasUnsafeDocPreviewSegment(relativePath.split('/'))) {
    return null
  }
  const rebuilt = new URL(buildDocPreviewUrl(grant.grantId, relativePath))
  rebuilt.search = parsed.search
  rebuilt.hash = parsed.hash
  const serialized = rebuilt.toString()
  const reparsed = parseDocPreviewUrl(serialized)
  return reparsed?.grantId === grant.grantId && reparsed.relativePath === relativePath
    ? serialized
    : null
}

/** Revalidate a grant's remembered URL before restoring it after an idle unmount. */
export function resolveRestoredDocPreviewUrl(grant: DocPreviewGrantHandle): string {
  return (grant.lastUrl && sanitizeDocPreviewUrl(grant, grant.lastUrl)) || grant.url
}

export function recordDocPreviewLocation(grant: DocPreviewGrantHandle, rawUrl: string): boolean {
  const safe = sanitizeDocPreviewUrl(grant, rawUrl)
  if (!safe) {
    return false
  }
  grant.lastUrl = safe
  return true
}

/** Accept fragment updates from in-page navigation only when path and query still match the committed document. */
export function recordDocPreviewInPageHash(grant: DocPreviewGrantHandle, rawUrl: string): boolean {
  const safe = sanitizeDocPreviewUrl(grant, rawUrl)
  const baseline = resolveRestoredDocPreviewUrl(grant)
  if (!safe) {
    return false
  }
  const next = new URL(safe)
  const current = new URL(baseline)
  if (next.pathname !== current.pathname || next.search !== current.search) {
    return false
  }
  grant.lastUrl = safe
  return true
}

/** Tracks last allowed same-grant navigation across idle discard and falls back to entry if restore fails. */
export function createDocPreviewLocationRestore(onFallbackToEntry: (entryUrl: string) => void) {
  let boundGrant: DocPreviewGrantHandle | null = null
  let restoreTarget: { url: string; relativePath: string } | null = null
  let fallingBack = false
  let lastStatus: { url: string; code: number } | null = null

  const matchesUrl = (a: string, b: string): boolean => a === b || isEntryDocPreviewUrl(a, b)

  const fallbackToEntry = (): boolean => {
    if (!restoreTarget || !boundGrant) {
      return false
    }
    restoreTarget = null
    fallingBack = true
    onFallbackToEntry(boundGrant.url)
    return true
  }

  return {
    beginAttach(handle: DocPreviewGrantHandle): string {
      boundGrant = handle
      const initialUrl = resolveRestoredDocPreviewUrl(handle)
      const target = !isEntryDocPreviewUrl(initialUrl, handle.url)
        ? parseDocPreviewUrl(initialUrl)
        : null
      restoreTarget = target?.relativePath
        ? { url: initialUrl, relativePath: target.relativePath }
        : null
      fallingBack = false
      lastStatus = null
      return initialUrl
    },
    onLoadStarted(url: string, entryUrl: string): void {
      lastStatus = null
      if (fallingBack && isEntryDocPreviewUrl(url, entryUrl)) {
        fallingBack = false
      }
    },
    shouldIgnoreLoadStop(): boolean {
      return fallingBack
    },
    onLoadSettled(): void {
      restoreTarget = null
    },
    onLoadFailed(): boolean {
      return fallingBack || fallbackToEntry()
    },
    onLoadFailure(payload: DocPreviewFileFailure): boolean {
      return Boolean(
        restoreTarget && payload.relativePath === restoreTarget.relativePath && fallbackToEntry()
      )
    },
    onDocumentCommitted(url: string): boolean {
      if (!boundGrant || fallingBack) {
        return false
      }
      if (lastStatus && matchesUrl(lastStatus.url, url) && lastStatus.code >= 400) {
        return false
      }
      return recordDocPreviewLocation(boundGrant, url)
    },
    onInPageNavigated(url: string): void {
      if (boundGrant && !fallingBack) {
        recordDocPreviewInPageHash(boundGrant, url)
      }
    },
    onMainFrameHttpStatus(code: number, url: string): void {
      lastStatus = { url, code }
      if (!restoreTarget || !matchesUrl(url, restoreTarget.url)) {
        return
      }
      if (code >= 400) {
        fallbackToEntry()
      } else {
        restoreTarget = null
      }
    }
  }
}
