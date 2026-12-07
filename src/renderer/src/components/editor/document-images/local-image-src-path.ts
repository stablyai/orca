import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { captureRuntimeEnvironmentRequestRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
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

export function getLocalImageCacheKey(
  absolutePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext,
  access?: LocalFileAccess
): string {
  const runtimeEnvironmentId = runtimeContext
    ? (runtimeTargetEnvironmentId(runtimeContext.target) ?? 'client')
    : 'client'
  // Committed chat attachments are immutable per-upload paths served directly by their owning host.
  // Canonicalize worktree fields so composer chips and transcript tiles share one cache entry,
  // while keeping SSH identity fenced for non-environment SSH reads.
  if (isCommittedAgentSessionAttachmentPath(absolutePath)) {
    const isEnvironment = runtimeContext?.target.kind === 'environment'
    const pairingRevision = isEnvironment
      ? captureRuntimeEnvironmentRequestRevision(
          runtimeContext.target.environmentId,
          runtimeContext.expectedEnvironmentPairingRevision
        )
      : runtimeContext?.expectedEnvironmentPairingRevision
    const sshScope = isEnvironment
      ? ['', '', '', '']
      : [
          runtimeContext?.connectionId ?? connectionId ?? 'local',
          runtimeContext?.expectedSshTargetId ?? '',
          runtimeContext?.expectedSshConnectionGeneration?.toString() ?? '',
          runtimeContext?.expectedExternalSshTargetId ?? ''
        ]
    return [
      runtimeEnvironmentId,
      pairingRevision?.toString() ?? '',
      ...sshScope,
      'committed-attachment',
      // Why: an image read under one access kind must never answer a request made under another.
      access?.kind ?? 'roots',
      access?.kind === 'document-resource' ? access.documentPath : '',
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
    access?.kind ?? 'roots',
    access?.kind === 'document-resource' ? access.documentPath : '',
    absolutePath
  ].join('\0')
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
