import {
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../../../src/shared/file-access/cross-platform-path'
import { splitFilePathLineSuffix } from '../../components/markdown/links/markdown-file-path-detection'
import {
  createMobileFilePreviewHref,
  type MobileFilePreviewRouteParams
} from '../preview/mobile-file-preview-route'

/** The workspace folder a document's relative links resolve from: its own folder, or the root for a
 *  chat attachment, as the host resolves those. Null for a terminal file, which the host places. */
export function mobileMarkdownLinkFolder(
  params: Pick<MobileFilePreviewRouteParams, 'source' | 'relativePath'>
): string | null {
  if (params.source === 'terminalArtifact') {
    return null
  }
  if (params.relativePath) {
    const source = params.relativePath.replaceAll('\\', '/')
    return source.slice(0, source.lastIndexOf('/') + 1)
  }
  return params.source === 'chatAttachment' ? '' : null
}

/** The workspace file `path` names, read from `folder`; null when only the host can say where it
 *  lands (absolute, home or outside the workspace). */
export function mobileMarkdownWorkspaceFile(folder: string, path: string): string | null {
  if (
    !path ||
    /^[\\/]/.test(path) ||
    /^~[\\/]/.test(path) ||
    /^[A-Za-z]:/.test(path) ||
    path.includes('\0')
  ) {
    return null
  }
  // Resolve under a virtual root; the host still authorizes the actual workspace read.
  const root = '/workspace'
  const target = resolveRuntimePath(`${root}/${folder}`, path)
  return relativePathInsideRoot(root, target) || null
}

export function mobileMarkdownFileLink(
  params: MobileFilePreviewRouteParams,
  pathText: string,
  anchor?: string
) {
  if (params.source === 'terminalArtifact' || !params.relativePath) {
    return null
  }
  const { path, line, column } = splitFilePathLineSuffix(pathText)
  const relativePath = mobileMarkdownWorkspaceFile(mobileMarkdownLinkFolder(params) ?? '', path)
  if (!relativePath) {
    return null
  }
  return createMobileFilePreviewHref({
    hostId: params.hostId,
    worktreeId: params.worktreeId,
    worktreeName: params.worktreeName,
    source: 'worktree',
    relativePath,
    ...(params.confined ? { confined: params.confined } : {}),
    ...(line !== null ? { line: String(line) } : {}),
    ...(line === null && anchor ? { anchor } : {}),
    ...(column !== null ? { column: String(column) } : {})
  })
}
