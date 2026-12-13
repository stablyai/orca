import {
  mobileFileMedia,
  mobileImageFileMedia,
  mobileTerminalArtifactMedia
} from '../media/mobile-file-media'
import { classifyMobileArtifact } from './mobile-artifact-kind'
import type { RpcAcceptedResult } from '../../transport/rpc/rpc-accepted-result'
import type { RpcFailure, RpcResponse } from '../../transport/rpc/rpc-wire-types'
import {
  filePreviewImageRead,
  filePreviewTextRead,
  terminalArtifactImageRead,
  terminalArtifactTextRead,
  type MobileFilePreviewRpcSender
} from './mobile-file-preview-operations'
import {
  isFileTooLargePreviewRefusal,
  normalizeMobileFilePreviewResult,
  previewErrorFromRefusal,
  type MobileFilePreviewResult
} from './mobile-file-preview-response'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource,
  type TerminalArtifactRetryOptions
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import { loadChunkedHtmlFilePreview } from './mobile-html-chunk-read'

export type MobileFilePreviewReadMethod = 'files.read' | 'files.readPreview'
export type MobileTerminalArtifactPreviewReadMethod =
  | 'files.readTerminalArtifact'
  | 'files.readTerminalArtifactPreview'

export type MobileFilePreviewSource =
  | {
      source: 'worktree'
      worktreeId: string
      relativePath: string
    }
  | MobileTerminalArtifactPreviewSource

export type MobileFilePreviewRequest =
  | {
      method: MobileFilePreviewReadMethod
      params: { worktree: string; relativePath: string }
    }
  | {
      method: MobileTerminalArtifactPreviewReadMethod
      params: { worktree: string; absolutePath: string; grantId: string }
    }

// Carry raw refusal codes: the preview uses them as fallback copy and grant refresh uses them to detect stale grants.
export type MobileFilePreviewOutcome =
  | { accepted: true; payload: unknown }
  | { accepted: false; refusal: RpcFailure['error'] }

export function createMobileFilePreviewRequest(
  worktreeIdOrSource: string | MobileFilePreviewSource,
  relativePath?: string
): MobileFilePreviewRequest {
  const source =
    typeof worktreeIdOrSource === 'string'
      ? { source: 'worktree' as const, worktreeId: worktreeIdOrSource, relativePath: relativePath! }
      : worktreeIdOrSource
  if (source.source === 'terminalArtifact') {
    const method =
      classifyMobileArtifact(source.absolutePath) === 'image'
        ? 'files.readTerminalArtifactPreview'
        : 'files.readTerminalArtifact'
    return {
      method,
      params: {
        worktree: `id:${source.worktreeId}`,
        absolutePath: source.absolutePath,
        grantId: source.grantId
      }
    }
  }
  return {
    method:
      classifyMobileArtifact(source.relativePath) === 'image' ? 'files.readPreview' : 'files.read',
    params: {
      worktree: `id:${source.worktreeId}`,
      relativePath: source.relativePath
    }
  }
}

export async function sendMobileFilePreviewRead(
  client: MobileFilePreviewRpcSender,
  request: MobileFilePreviewRequest
): Promise<MobileFilePreviewOutcome> {
  switch (request.method) {
    case 'files.read':
      return settlePreviewSend(
        await filePreviewTextRead.request(client, request.params),
        filePreviewTextRead.interpret
      )
    case 'files.readPreview':
      return settlePreviewSend(
        await filePreviewImageRead.request(client, request.params),
        filePreviewImageRead.interpret
      )
    case 'files.readTerminalArtifact':
      return settlePreviewSend(
        await terminalArtifactTextRead.request(client, request.params),
        terminalArtifactTextRead.interpret
      )
    case 'files.readTerminalArtifactPreview':
      return settlePreviewSend(
        await terminalArtifactImageRead.request(client, request.params),
        terminalArtifactImageRead.interpret
      )
  }
}

export function settlePreviewSend(
  reply: RpcResponse,
  interpret: (reply: RpcResponse) => RpcAcceptedResult<unknown>
): MobileFilePreviewOutcome {
  const verdict = interpret(reply)
  if (verdict.accepted) {
    return { accepted: true, payload: verdict.value }
  }
  // The skip policy declines only a refusal; an ok reply is accepted or throws as incompatible.
  if (reply.ok) {
    throw new Error('Preview reply was neither accepted nor refused')
  }
  return { accepted: false, refusal: reply.error }
}

export async function loadMobileFilePreview(
  client: MobileFilePreviewRpcSender,
  worktreeIdOrSource: string | MobileFilePreviewSource,
  relativePath?: string,
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileFilePreviewResult> {
  let source: MobileFilePreviewSource =
    typeof worktreeIdOrSource === 'string'
      ? { source: 'worktree', worktreeId: worktreeIdOrSource, relativePath: relativePath! }
      : worktreeIdOrSource
  const media =
    source.source === 'worktree'
      ? mobileFileMedia(source.worktreeId, source.relativePath)
      : mobileTerminalArtifactMedia(source)
  if (media) {
    return { status: 'ready', kind: 'media', media }
  }
  const request = createMobileFilePreviewRequest(source)
  let read = await sendMobileFilePreviewRead(client, request)
  if (!read.accepted && source.source === 'terminalArtifact') {
    const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
      client,
      source,
      read.refusal,
      options
    )
    if (refreshed && options.isCurrent?.() !== false) {
      source = refreshed
      options.onTerminalArtifactSourceRefreshed?.(refreshed)
      read = await sendMobileFilePreviewRead(client, createMobileFilePreviewRequest(source))
    }
  }
  const previewPath = previewPathForSource(source)
  const isHtml = classifyMobileArtifact(previewPath) === 'html'
  if (!read.accepted && isFileTooLargePreviewRefusal(read.refusal)) {
    const largeImage =
      request.method === 'files.readPreview' ||
      request.method === 'files.readTerminalArtifactPreview'
        ? mobileImageFileMedia(source)
        : null
    if (largeImage) {
      return { status: 'ready', kind: 'media', media: largeImage }
    }
    if (isHtml) {
      return loadChunkedHtmlFilePreview(
        client,
        source,
        previewErrorFromRefusal(read.refusal),
        options
      )
    }
  }
  if (!read.accepted) {
    return previewErrorFromRefusal(read.refusal)
  }
  const normalized = normalizeMobileFilePreviewResult(previewPath, read.payload)
  if (
    isHtml &&
    normalized.status === 'ready' &&
    normalized.kind === 'html' &&
    normalized.truncated
  ) {
    return loadChunkedHtmlFilePreview(client, source, normalized, options)
  }
  return normalized
}

function previewPathForSource(source: MobileFilePreviewSource): string {
  return source.source === 'terminalArtifact' ? source.absolutePath : source.relativePath
}
