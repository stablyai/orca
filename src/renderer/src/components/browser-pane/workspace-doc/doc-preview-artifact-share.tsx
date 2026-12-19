import {
  ARTIFACT_MAX_CONTENT_BYTES,
  type ArtifactWriteRequest
} from '../../../../../shared/artifacts/artifacts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { DocPreviewGrantOwner } from '../../../../../preload/api/document-preview/doc-preview-api'
import { ArtifactPublishButton } from '@/components/artifacts/ArtifactPublishButton'
import { ArtifactPublishPreparationError } from '@/components/artifacts/artifact-publish-flow'
import { withSharedVisualImages } from '@/components/native-chat/media/visuals/native-chat-visual-share'
import { isShareableHtmlPath } from '@/components/editor/panel/editor-artifact-upload'
import type { DocPreviewGrantLocation } from '@/lib/browser/documents/doc-preview-grants'
import {
  fileArtifactSourceKey,
  type FileArtifactOwner
} from '@/lib/files/artifacts/file-artifact-source-key'
import { basename } from '@/lib/path'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { readRemoteFilePreview } from '@/runtime/files/reads/runtime-paged-file-read'
import {
  collapseRuntimePathSlashes,
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathSeparators,
  relativePathInsideRoot,
  trimRuntimePathTrailingSlash
} from '../../../../../shared/file-access/cross-platform-path'
import type { RuntimeFilePreviewResult } from '../../../../../shared/file-content/runtime-file-read'
import type { RuntimeTerminalPathResolution } from '../../../../../shared/terminal/runtime-terminal-file-path'
import {
  acquireTerminalArtifactGrant,
  pinTerminalArtifactGrantTarget,
  type TerminalArtifactGrantTarget
} from '@/runtime/files/grants/runtime-terminal-artifact-grant'

/** The host a grant reads from, spelled as the editor's route for that host. */
export function docPreviewGrantFileOwner(owner: DocPreviewGrantOwner): FileArtifactOwner {
  return {
    executionHostId: toRuntimeExecutionHostId(owner.environmentId),
    runtimeEnvironmentId: owner.environmentId
  }
}

function preparationCauseError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code })
}

function matchesGrantEntryPath(location: DocPreviewGrantLocation, filePath: string): boolean {
  const relative = relativePathInsideRoot(location.requestBase, filePath)
  if (!relative) {
    return false
  }
  const entry = location.entryRelativePath.replace(/\\/g, '/')
  return isCaseInsensitiveRuntimeRoot(location.requestBase)
    ? relative.toLowerCase() === entry.toLowerCase()
    : relative === entry
}

function isCanonicalPathInsideBase(canonicalBase: string, canonicalTarget: string): boolean {
  // Keep host-canonical paths byte-exact (no NFC folding), matching doc-preview-grant-registry.ts.
  const isWindows = isWindowsAbsolutePathLike(canonicalBase)
  const foldCase = isCaseInsensitiveRuntimeRoot(canonicalBase)
  const normalize = (value: string): string => {
    const collapsed = trimRuntimePathTrailingSlash(
      isWindows ? normalizeRuntimePathSeparators(value) : collapseRuntimePathSlashes(value)
    )
    return foldCase ? collapsed.toLowerCase() : collapsed
  }
  const base = normalize(canonicalBase)
  const target = normalize(canonicalTarget)
  if (!base || target === base || target.split('/').includes('..')) {
    return false
  }
  const prefix = base === '/' || /^[a-z]:\/$/i.test(base) ? base : `${base}/`
  return target.startsWith(prefix)
}

async function readDocPreviewGrantFile(
  location: DocPreviewGrantLocation,
  filePath: string
): Promise<RuntimeFilePreviewResult> {
  if (!matchesGrantEntryPath(location, filePath)) {
    throw preparationCauseError('outside_grant_root')
  }
  const { owner } = location
  const target = { kind: 'environment' as const, environmentId: owner.environmentId }
  if (owner.fileAccess === 'terminal-artifact') {
    const context: TerminalArtifactGrantTarget = pinTerminalArtifactGrantTarget({
      target,
      worktreeId: owner.worktreeSelector,
      absolutePath: filePath
    })
    const [grant, baseResolution] = await Promise.all([
      acquireTerminalArtifactGrant(context),
      callRuntimeRpc<RuntimeTerminalPathResolution>(
        target,
        'files.resolveTerminalPath',
        { worktree: owner.worktreeSelector, pathText: location.requestBase },
        {
          timeoutMs: 15_000,
          expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision
        }
      )
    ])
    if (!grant) {
      throw preparationCauseError('file_not_found')
    }
    // Match HtmlDocPreview: require the host-canonical file to stay inside the host-canonical request base.
    const canonicalBase =
      baseResolution.exists && baseResolution.isDirectory ? baseResolution.absolutePath : null
    if (!canonicalBase || !isCanonicalPathInsideBase(canonicalBase, grant.absolutePath)) {
      throw preparationCauseError('outside_grant_root')
    }
    return readRemoteFilePreview(
      {
        target,
        worktree: owner.worktreeSelector,
        grantId: grant.grantId,
        absolutePath: grant.absolutePath,
        expectedEnvironmentPairingRevision: context.expectedEnvironmentPairingRevision
      },
      { pageOversized: true, maxPagedBytes: ARTIFACT_MAX_CONTENT_BYTES }
    )
  }
  // The grant's own selector and root, which may be a chat's scratch folder rather than a workspace.
  const relativePath = relativePathInsideRoot(owner.worktreeRoot, filePath)
  if (!relativePath) {
    throw preparationCauseError('outside_grant_root')
  }
  return readRemoteFilePreview(
    { target, worktree: owner.worktreeSelector, relativePath },
    { pageOversized: true, maxPagedBytes: ARTIFACT_MAX_CONTENT_BYTES }
  )
}

/** Reads the document from the host its grant was minted for, never the one selected now. */
export async function readDocPreviewArtifactRequest(
  location: DocPreviewGrantLocation,
  filePath: string,
  sourceKey: string
): Promise<ArtifactWriteRequest> {
  let result: RuntimeFilePreviewResult
  try {
    result = await readDocPreviewGrantFile(location, filePath)
  } catch (error) {
    if (error instanceof ArtifactPublishPreparationError) {
      throw error
    }
    if (error instanceof RuntimeRpcCallError) {
      if (error.message === 'file_too_large') {
        throw new ArtifactPublishPreparationError('too-large', { cause: error })
      }
      if (error.message === 'binary_file') {
        throw new ArtifactPublishPreparationError('binary', { cause: error })
      }
    }
    throw new ArtifactPublishPreparationError('unreadable', { cause: error })
  }
  if (result.isBinary) {
    throw new ArtifactPublishPreparationError('binary')
  }
  return {
    sourceKey,
    content: result.content,
    contentType: 'text/html',
    fileName: basename(filePath)
  }
}

/** The toolbar's Share button for an HTML preview with a live grant; undefined for anything else. */
export function buildDocPreviewShareControl(
  filePath: string,
  location: DocPreviewGrantLocation | null
): React.ReactNode {
  if (!location || !isShareableHtmlPath(filePath)) {
    return undefined
  }
  const sourceKey = fileArtifactSourceKey(docPreviewGrantFileOwner(location.owner), filePath)
  return (
    <ArtifactPublishButton
      sourceKey={sourceKey}
      size="icon-xs"
      variant="muted-field-icon"
      createRequest={async () =>
        withSharedVisualImages(await readDocPreviewArtifactRequest(location, filePath, sourceKey), {
          target: { kind: 'environment', environmentId: location.owner.environmentId },
          path: filePath
        })
      }
    />
  )
}
