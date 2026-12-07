import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { getRemoteFileArgs } from '@/runtime/files/runtime-file-routing'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { isCommittedAgentSessionAttachmentPath } from '../../../../../shared/agent-session/agent-session-attachments'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import { filesystemPathToFileUri } from '../../../../../shared/file-links/file-uri-path'
import { isWindowsAbsolutePathLike } from '../../../../../shared/file-access/cross-platform-path'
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
  access?: LocalFileAccess
): string {
  const runtimeEnvironmentId = runtimeContext
    ? (runtimeTargetEnvironmentId(runtimeContext.target) ?? 'client')
    : 'client'
  const accessKind = access?.kind ?? 'roots'
  const documentPath = access?.kind === 'document-resource' ? access.documentPath : ''
  if (canUseCanonicalCommittedAttachmentKey(absolutePath, connectionId, runtimeContext)) {
    const pairingRevision =
      runtimeContext?.target.kind === 'environment'
        ? captureRuntimeEnvironmentRequestRevision(
            runtimeContext.target.environmentId,
            runtimeContext.expectedEnvironmentPairingRevision
          )
        : undefined
    return [
      runtimeEnvironmentId,
      pairingRevision?.toString() ?? '',
      'committed-attachment',
      // Why: an image read under one access kind must never answer a request made under another.
      accessKind,
      documentPath,
      absolutePath
    ].join('\0')
  }
  return [
    runtimeEnvironmentId,
    runtimeContext?.expectedEnvironmentPairingRevision?.toString() ?? '',
    runtimeContext?.connectionId ?? connectionId ?? 'local',
    runtimeContext?.expectedExecutionHostId ?? 'unknown-host',
    runtimeContext?.expectedSshTargetId ?? '',
    runtimeContext?.expectedSshConnectionGeneration?.toString() ?? '',
    runtimeContext?.expectedExternalSshTargetId ?? '',
    runtimeContext?.worktreeId ?? 'unknown-worktree',
    runtimeContext?.worktreePath ?? '',
    // Why: an image read under one access kind must never answer a request made under another.
    accessKind,
    documentPath,
    absolutePath
  ].join('\0')
}

/** Pin an omitted environment pairing revision before keying or queueing a read. */
export function pinLocalImageRuntimeContext(
  runtimeContext: LocalImageRuntimeContext | undefined
): LocalImageRuntimeContext | undefined {
  if (
    runtimeContext?.target.kind !== 'environment' ||
    runtimeContext.expectedEnvironmentPairingRevision !== undefined
  ) {
    return runtimeContext
  }
  const revision = captureRuntimeEnvironmentRequestRevision(runtimeContext.target.environmentId)
  return revision === undefined
    ? runtimeContext
    : { ...runtimeContext, expectedEnvironmentPairingRevision: revision }
}

export function unpinnedLocalImageEnvironmentId(
  runtimeContext: LocalImageRuntimeContext | null | undefined
): string | undefined {
  return runtimeContext?.target.kind === 'environment' &&
    runtimeContext.expectedEnvironmentPairingRevision === undefined
    ? runtimeContext.target.environmentId
    : undefined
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
  const absolutePath = resolveImageAbsolutePath(rawSrc, filePath)
  return absolutePath
    ? getLocalImageCacheKey(absolutePath, connectionId, runtimeContext, access)
    : null
}
