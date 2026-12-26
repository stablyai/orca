import { normalizeRelativePath } from '../../../../shared/file-access/cross-platform-path'

/**
 * Hidden temp sibling of a runtime-relative path, so a failed write never leaves a
 * plausible-looking file. Not derived from the basename: a valid long name plus a suffix can
 * exceed NAME_MAX.
 */
export function runtimeSiblingTempPath(relativePath: string, kind: 'save' | 'upload'): string {
  const normalized = normalizeRelativePath(relativePath, '/')
  const dir = normalized.slice(0, normalized.lastIndexOf('/') + 1)
  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
  return `${dir}.orca-${kind}-${nonce}`
}
