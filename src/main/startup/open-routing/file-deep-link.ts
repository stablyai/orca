import type { RuntimeFileOpenPosition } from '../../../shared/file-access/runtime-editor-file-open'
import { parseFileLinkLocation } from '../../../shared/file-links/file-link-location'
import { fileUriToFilesystemPath } from '../../../shared/file-links/file-uri-path'

export type FileDeepLink = { path: string; position?: RuntimeFileOpenPosition }

/** `orca://file/<absolute path>[:<line>[:<column>]]`, the shape of `vscode://file/…`. */
export function parseFileDeepLink(value: string): FileDeepLink | null {
  // An unencoded `?` or `#` cuts the path short, which could name a different file.
  if (/[?#]/.test(value)) {
    return null
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'orca:' || url.host !== 'file') {
    return null
  }
  // Split before decoding, so an encoded colon stays part of the file name.
  const location = parseFileLinkLocation(url.pathname)
  if (!location || (location.line === null && location.pathText !== url.pathname)) {
    return null
  }
  const { line, column } = location
  const decoded = fileUriToFilesystemPath(new URL(`file://${location.pathText}`))
  // `encodeURI` writes a Windows path as `C:%5Crepo%5Ca.ts`.
  const path = decoded?.replace(/^\/(?=[A-Za-z]:\\)/, '')
  if (!path || path === '/') {
    return null
  }
  return {
    path,
    ...(line === null ? {} : { position: column === null ? { line } : { line, column } })
  }
}
