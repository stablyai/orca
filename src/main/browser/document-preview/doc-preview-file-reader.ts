import { desktopServerCalls } from '../../runtime/environments/requests/desktop-server-calls'
import { extname } from 'node:path'
import type { RuntimeFilePreviewResult } from '../../../shared/file-content/runtime-file-read'
import type { DocPreviewFileFailureReason } from '../../../shared/document-preview/doc-preview-scheme'
import { FONT_FILE_MIME_TYPES } from '../../../shared/file-preview/font-file-extensions'
import { IMAGE_AND_PDF_PREVIEW_MIME_TYPES } from '../../../shared/file-preview/file-preview-kind'
import { MEDIA_FILE_MIME_TYPES } from '../../../shared/file-preview/media-mime-types'
import { BINARY_PROBE_BYTES, isBinaryBuffer } from '../../../shared/file-preview/binary-buffer'
import { isDocPreviewHtmlPath } from '../../../shared/document-preview/doc-preview-file-access'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import {
  resolveDocPreviewAuthorityPaths,
  resolveDocPreviewCandidatePath,
  resolveDocPreviewTargetPath,
  toRuntimeWorktreeRelativeDirectoryPath,
  toRuntimeWorktreeRelativePath,
  type DocPreviewGrant
} from './doc-preview-grant-registry'
import {
  previewPairingRevision,
  takeDocPreviewReadIntent,
  type DocPreviewReadIntent
} from './doc-preview-read-intent'
import { getRuntimeEnvironmentRegistryRoot } from '../../runtime/environments/catalog/runtime-environment-registry-root'
import {
  readDocPreviewGrantedFile,
  readDocPreviewTerminalFile
} from './doc-preview-terminal-file-reader'
import {
  openWorkspaceDocPreviewMedia,
  readRuntimeDocPreviewFileInChunks,
  RUNTIME_TOO_LARGE_ERROR,
  type DocPreviewHtmlSource,
  type DocPreviewMediaRequest,
  type DocPreviewMediaSource,
  type PagedDocPreviewFile
} from './doc-preview-ranged-read'
import {
  openGrantedDocPreviewMedia,
  readGrantedDocPreviewFileInChunks
} from './doc-preview-granted-file-read'
import type { RuntimeDocPreviewReadParams } from './doc-preview-runtime-read-contract'
import { REMOTE_PREVIEW_UPDATE_REQUIRED_MESSAGE } from '../../media/remote-file-preview-reader'
import { translateMain } from '../../i18n/main-i18n'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

const DOC_PREVIEW_READ_TIMEOUT_MS = 15_000

const UNSERVABLE_ASSET_PREVIEW_MESSAGE = 'This workspace cannot send this file type to a preview.'

// Reject clamped text rather than rendering a partial document.
const TRUNCATED_PREVIEW_MESSAGE = 'This document is too large for the server to send in full.'

const RUNTIME_DOC_PREVIEW_UPDATE_REQUIRED_MESSAGE =
  'Secure document previews require a newer Orca on the paired machine. Update it and try again.'

function isTooLargeReadError(error: unknown): boolean {
  return error instanceof Error && error.message === RUNTIME_TOO_LARGE_ERROR
}

export type DocPreviewReadOutcome =
  | { ok: true; bytes: Buffer; contentType: string }
  | { ok: true; html: DocPreviewHtmlSource; contentType: string }
  | { ok: true; media: DocPreviewMediaSource; contentType: string }
  | { ok: false; status: number; reason: DocPreviewFileFailureReason; message: string }

const DOC_PREVIEW_CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  ...IMAGE_AND_PDF_PREVIEW_MIME_TYPES,
  ...FONT_FILE_MIME_TYPES,
  ...MEDIA_FILE_MIME_TYPES
}

function isDocPreviewMediaPath(path: string): boolean {
  return MEDIA_FILE_MIME_TYPES[extname(path).toLowerCase()] !== undefined
}

export function docPreviewContentType(relativePath: string): string {
  return (
    DOC_PREVIEW_CONTENT_TYPES[extname(relativePath).toLowerCase()] ?? 'application/octet-stream'
  )
}

type PreviewFileBytes = {
  content: string
  isBinary: boolean
  truncated?: boolean
  /** Distinguishes a served empty binary from an unsupported format. */
  mimeType?: string
}

const TOO_LARGE_OUTCOME: DocPreviewReadOutcome = {
  ok: false,
  status: 413,
  reason: 'too-large',
  message: TRUNCATED_PREVIEW_MESSAGE
}

const UNSUPPORTED_ASSET_OUTCOME: DocPreviewReadOutcome = {
  ok: false,
  status: 415,
  reason: 'unsupported-asset',
  message: UNSERVABLE_ASSET_PREVIEW_MESSAGE
}

function toPagedOutcome(file: PagedDocPreviewFile, contentType: string): DocPreviewReadOutcome {
  if ('html' in file) {
    // Reject a short probe before the browser can start interpreting the document.
    if (file.html.first.length < BINARY_PROBE_BYTES) {
      return notFoundOutcome()
    }
    return isBinaryBuffer(file.html.first)
      ? UNSUPPORTED_ASSET_OUTCOME
      : { ok: true, html: file.html, contentType }
  }
  return !file.mimeType && isBinaryBuffer(file.bytes)
    ? UNSUPPORTED_ASSET_OUTCOME
    : { ok: true, bytes: file.bytes, contentType }
}

function toOutcome(source: PreviewFileBytes, contentType: string): DocPreviewReadOutcome {
  if (source.truncated) {
    return TOO_LARGE_OUTCOME
  }
  if (!source.isBinary) {
    return { ok: true, bytes: Buffer.from(source.content, 'utf8'), contentType }
  }
  if (source.content) {
    return { ok: true, bytes: Buffer.from(source.content, 'base64'), contentType }
  }
  // Older hosts use empty binary content without a MIME type to signal an unsupported format.
  return source.mimeType
    ? { ok: true, bytes: Buffer.alloc(0), contentType }
    : UNSUPPORTED_ASSET_OUTCOME
}

async function readRuntimeDocPreviewFile(
  environmentId: string,
  params: RuntimeDocPreviewReadParams,
  intent: DocPreviewReadIntent
): Promise<PreviewFileBytes> {
  const response = await (desktopServerCalls?.call ?? callRuntimeEnvironment)(
    getRuntimeEnvironmentRegistryRoot(),
    environmentId,
    'files.readDocPreview',
    params,
    DOC_PREVIEW_READ_TIMEOUT_MS,
    intent.revision,
    undefined,
    intent
  )
  if (!response.ok) {
    // Old hosts lack scoped reads; report the required update instead of method_not_found.
    throw new Error(
      isMethodMissing(response.error, HOSTS_BEFORE.v1_4_191)
        ? RUNTIME_DOC_PREVIEW_UPDATE_REQUIRED_MESSAGE
        : response.error.message
    )
  }
  const preview = response.result as RuntimeFilePreviewResult
  return {
    content: preview.content,
    isBinary: preview.isBinary,
    ...(preview.mimeType ? { mimeType: preview.mimeType } : {})
  }
}

function notFoundOutcome(message = 'Not found'): DocPreviewReadOutcome {
  return { ok: false, status: 404, reason: 'unreadable', message }
}

function runtimeWorkspaceReadParams(
  grant: DocPreviewGrant,
  absolutePath: string
): RuntimeDocPreviewReadParams | null {
  const { worktreeRoot, worktreeSelector } = grant.owner
  const worktreeRelativePath = toRuntimeWorktreeRelativePath(worktreeRoot, absolutePath)
  const authority = resolveDocPreviewAuthorityPaths(grant)
  const entryRelativePath = authority.entryPath
    ? toRuntimeWorktreeRelativePath(worktreeRoot, authority.entryPath)
    : null
  if (!worktreeRelativePath || !entryRelativePath) {
    return null
  }
  return {
    worktree: worktreeSelector,
    relativePath: worktreeRelativePath,
    entryRelativePath,
    implicitRootRelativePath: authority.implicitRootPath
      ? toRuntimeWorktreeRelativeDirectoryPath(worktreeRoot, authority.implicitRootPath)
      : null,
    authorizedRootRelativePaths: authority.authorizedRootPaths
      .map((root) => toRuntimeWorktreeRelativeDirectoryPath(worktreeRoot, root))
      .filter((root): root is string => root !== null)
  }
}

export async function readDocPreviewFile(
  grant: DocPreviewGrant,
  relativePath: string,
  mediaRequest: DocPreviewMediaRequest = {
    firstRead: { offset: 0, length: 1 },
    signal: new AbortController().signal
  }
): Promise<DocPreviewReadOutcome> {
  const candidatePath = resolveDocPreviewCandidatePath(grant, relativePath)
  if (!candidatePath) {
    return notFoundOutcome()
  }
  const absolutePath = resolveDocPreviewTargetPath(grant, relativePath)
  if (!absolutePath) {
    return {
      ok: false,
      status: 403,
      reason: 'authorization-required',
      message: translateMain(
        'browser.docPreview.permissionRequired',
        'This file needs permission before the preview can read it.'
      )
    }
  }
  const contentType = docPreviewContentType(relativePath)
  const media = isDocPreviewMediaPath(relativePath)
  const streamHtml = relativePath === grant.entryRelativePath && isDocPreviewHtmlPath(relativePath)
  const intent = takeDocPreviewReadIntent(grant, relativePath)
  try {
    if (desktopServerCalls) {
      intent.revision = await previewPairingRevision(grant, mediaRequest.signal)
      mediaRequest.signal.throwIfAborted()
    }
    const runtimeOwner = grant.owner
    const terminalRead =
      runtimeOwner.fileAccess === 'terminal-artifact'
        ? await readDocPreviewTerminalFile(grant, absolutePath, intent)
        : null
    if (terminalRead && 'grantedFile' in terminalRead) {
      const { grantedFile } = terminalRead
      // Classify the host's target, so a media-named link can't stream another file type.
      if (!media || !isDocPreviewMediaPath(grantedFile.absolutePath)) {
        try {
          return toOutcome(await readDocPreviewGrantedFile(grantedFile, intent), contentType)
        } catch (error) {
          if (!isTooLargeReadError(error)) {
            throw error
          }
          const paged = await readGrantedDocPreviewFileInChunks(
            grant,
            grantedFile,
            mediaRequest.signal,
            streamHtml,
            intent
          )
          return toPagedOutcome(paged, contentType)
        }
      }
      const source = await openGrantedDocPreviewMedia(
        grant,
        grantedFile,
        mediaRequest,
        intent
      ).catch((error: unknown) => {
        // Hosts without granted-file range reads can only be updated.
        if (error instanceof Error && error.message === REMOTE_PREVIEW_UPDATE_REQUIRED_MESSAGE) {
          return null
        }
        throw error
      })
      return source ? { ok: true, media: source, contentType } : UNSUPPORTED_ASSET_OUTCOME
    }
    const params = terminalRead?.workspaceParams ?? runtimeWorkspaceReadParams(grant, absolutePath)
    if (!params) {
      // Runtime file reads cannot address documents outside the worktree.
      return notFoundOutcome()
    }
    if (media) {
      const source = await openWorkspaceDocPreviewMedia(
        grant,
        runtimeOwner.environmentId,
        params,
        mediaRequest,
        intent
      ).catch((error: unknown) => {
        // Hosts before media previews refuse it by size or lack ranged reads.
        if (isTooLargeReadError(error)) {
          return null
        }
        throw error
      })
      return source ? { ok: true, media: source, contentType } : UNSUPPORTED_ASSET_OUTCOME
    }
    try {
      return toOutcome(
        await readRuntimeDocPreviewFile(runtimeOwner.environmentId, params, intent),
        contentType
      )
    } catch (error) {
      if (!isTooLargeReadError(error)) {
        throw error
      }
      const paged = await readRuntimeDocPreviewFileInChunks(
        grant,
        runtimeOwner.environmentId,
        params,
        mediaRequest.signal,
        streamHtml,
        intent
      )
      return toPagedOutcome(paged, contentType)
    }
  } catch (error) {
    return isTooLargeReadError(error)
      ? TOO_LARGE_OUTCOME
      : notFoundOutcome(error instanceof Error ? error.message : undefined)
  }
}
