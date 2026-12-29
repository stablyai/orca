import { repositoryRootHref } from '@/lib/editor/markdown/markdown-internal-links'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { getRemoteFileArgs } from '@/runtime/files/runtime-file-routing'
import type { WorktreeFileChangeEventDetail } from '@/runtime/files/watching/worktree-file-change-event'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  isWindowsAbsolutePathLike,
  normalizeRuntimePathForComparison
} from '#shared/file-access/cross-platform-path'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import { filesystemPathToFileUri } from '../../../../../shared/file-links/file-uri-path'
import { resolveImageAbsolutePath } from '../markdown/link-routing/markdown-preview-links'
import {
  isBrowserAttachmentFileToken,
  readBrowserAttachmentFile
} from '@/lib/files/drop/browser-attachment-files'

export type LocalImageRuntimeContext = Omit<RuntimeFileOperationArgs, 'connectionId'> & {
  connectionId?: string | null
}

export function isExternalUrl(src: string): boolean {
  return /^(?:https?|data|blob):/i.test(src)
}

/** Encode absolute filesystem paths as file URIs so `#`, `?`, and `%` stay literal; leave URLs,
 *  relative references, and browser-file tokens as-is. */
export function localImagePathToSrc(source: string): string {
  if (
    isExternalUrl(source) ||
    /^file:/i.test(source) ||
    isBrowserAttachmentFileToken(source) ||
    readBrowserAttachmentFile(source) ||
    !(source.startsWith('/') || isWindowsAbsolutePathLike(source))
  ) {
    return source
  }
  try {
    return filesystemPathToFileUri(source)
  } catch {
    // Malformed historical paths (e.g. unpaired UTF-16 surrogates) fall back so the resolver returns null.
    return source
  }
}

function canUseCanonicalCommittedAttachmentKey(
  absolutePath: string,
  connectionId: string | null | undefined,
  runtimeContext: LocalImageRuntimeContext | undefined
): boolean {
  if (!isCommittedAgentSessionAttachmentPath(absolutePath)) {
    return false
  }
  // Never bypass external-SSH ownership checks via a canonical cache entry.
  if (runtimeContext?.expectedExternalSshTargetId?.trim()) {
    return false
  }
  const effectiveConnectionId = runtimeContext?.connectionId ?? connectionId ?? undefined
  if (runtimeContext?.target.kind === 'environment') {
    // Only canonicalize when readRuntimeFilePreview routes to the host's attachment store.
    return (
      !runtimeContext.worktreeId ||
      getRemoteFileArgs(
        { ...runtimeContext, connectionId: effectiveConnectionId },
        absolutePath
      ) === null
    )
  }
  // Keep direct-SSH host isolation intact when reading without a paired runtime environment.
  return (
    !effectiveConnectionId &&
    !runtimeContext?.expectedSshTargetId &&
    runtimeContext?.expectedSshConnectionGeneration === undefined
  )
}

export function getLocalImageCacheKey(
  absolutePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext,
  access?: LocalFileAccess,
  rootPath?: string | null
): string {
  const runtimeEnvironmentId = runtimeContext
    ? (runtimeTargetEnvironmentId(runtimeContext.target) ?? 'client')
    : 'client'
  // Why: an image read under one access kind must never answer a request made under another.
  const accessKind = access?.kind ?? 'roots'
  const documentPath = access?.kind === 'document-resource' ? access.documentPath : ''
  const pairingRevision = runtimeContext?.expectedEnvironmentPairingRevision?.toString() ?? ''
  if (canUseCanonicalCommittedAttachmentKey(absolutePath, connectionId, runtimeContext)) {
    return [
      runtimeEnvironmentId,
      pairingRevision,
      'committed-attachment',
      accessKind,
      documentPath,
      absolutePath
    ].join('\0')
  }
  return [
    runtimeEnvironmentId,
    pairingRevision,
    runtimeContext?.connectionId ?? connectionId ?? 'local',
    runtimeContext?.expectedExecutionHostId ?? 'unknown-host',
    runtimeContext?.expectedSshTargetId ?? '',
    runtimeContext?.expectedSshConnectionGeneration?.toString() ?? '',
    runtimeContext?.expectedExternalSshTargetId ?? '',
    runtimeContext?.worktreeId ?? 'unknown-worktree',
    runtimeContext?.worktreePath ?? '',
    accessKind,
    documentPath,
    rootPath ?? '',
    absolutePath
  ].join('\0')
}

export function localImageCacheKeyMatchesPath(
  key: string,
  matchesPath: (normalizedPath: string) => boolean
): boolean {
  const absolutePathSeparator = key.lastIndexOf('\0')
  const absolutePath = key.slice(absolutePathSeparator + 1)
  if (absolutePath && matchesPath(normalizeRuntimePathForComparison(absolutePath))) {
    return true
  }

  const rootPathSeparator = key.lastIndexOf('\0', absolutePathSeparator - 1)
  if (rootPathSeparator === absolutePathSeparator - 1) {
    return false
  }

  // Six-field canonical attachment keys end with the document path and attachment path.
  let separator = -1
  for (let field = 0; field < 6; field += 1) {
    separator = key.indexOf('\0', separator + 1)
    if (separator === -1) {
      return false
    }
  }

  const rootPath = key.slice(rootPathSeparator + 1, absolutePathSeparator)
  return matchesPath(normalizeRuntimePathForComparison(rootPath))
}

/** Hosts can share a path. A runtime's changes name no SSH connection, so there its environment decides. */
export function isLocalImageCacheKeyOnChangedHost(
  key: string,
  { payload, runtimeEnvironmentId }: WorktreeFileChangeEventDetail
): boolean {
  const [keyEnvironmentId, , keyConnectionId] = key.split('\0', 3)
  return runtimeEnvironmentId === null
    ? keyEnvironmentId === 'client' && keyConnectionId === (payload.connectionId ?? 'local')
    : keyEnvironmentId === runtimeEnvironmentId
}

/** The file an image names, and the repository copy that wins over it when the source is root-relative. */
export function resolveLocalImagePaths(
  rawSrc: string,
  filePath: string,
  runtimeContext?: LocalImageRuntimeContext
): { absolutePath: string; rootPath: string | null } | null {
  const absolutePath = resolveImageAbsolutePath(rawSrc, filePath)
  if (!absolutePath) {
    return null
  }
  const rootSrc = repositoryRootHref(rawSrc, filePath, runtimeContext?.worktreePath)
  return { absolutePath, rootPath: rootSrc ? resolveImageAbsolutePath(rootSrc, filePath) : null }
}

/** The cache identity of a local image, or null when it is external or has no owner yet. */
export function getLocalImageSrcCacheKey(
  rawSrc: string | undefined,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess
): string | null {
  if (rawSrc && readBrowserAttachmentFile(rawSrc)) {
    return getLocalImageCacheKey(rawSrc)
  }
  if (!rawSrc || isExternalUrl(rawSrc) || runtimeContext === null) {
    return null
  }
  const paths = resolveLocalImagePaths(rawSrc, filePath, runtimeContext)
  return paths
    ? getLocalImageCacheKey(
        paths.absolutePath,
        connectionId,
        runtimeContext,
        access,
        paths.rootPath
      )
    : null
}
