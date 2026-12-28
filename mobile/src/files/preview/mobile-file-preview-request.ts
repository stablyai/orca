import { terminalArtifactPreviewMatchesBase } from './mobile-file-preview-editability'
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
  terminalArtifactWrite,
  type MobileFilePreviewRpcSender
} from './mobile-file-preview-operations'
import {
  isFileTooLargePreviewRefusal,
  normalizeMobileFilePreviewResult,
  previewError,
  previewErrorFromRefusal,
  terminalArtifactPreviewChangedError,
  type MobileFilePreviewResult
} from './mobile-file-preview-response'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource,
  type TerminalArtifactRetryOptions
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import { readCachedLargeHtmlPreview, settleMobileFilePreviewRead } from './mobile-html-chunk-read'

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
      params: { worktree: string; absolutePath: string; grantId: string; forSave?: boolean }
    }

// Carry raw refusal codes: the preview uses them as fallback copy and grant refresh uses them to detect stale grants.
type MobileFilePreviewOutcome =
  | { accepted: true; payload: unknown }
  | { accepted: false; refusal: RpcFailure['error'] }

type TerminalArtifactSource = MobileTerminalArtifactPreviewSource
type TerminalArtifactSaveOptions = TerminalArtifactRetryOptions & {
  baseContent?: string
  isCurrent?: () => boolean
}

export function createMobileFilePreviewRequest(
  worktreeIdOrSource: string | MobileFilePreviewSource,
  relativePath?: string
): MobileFilePreviewRequest {
  const source =
    typeof worktreeIdOrSource === 'string'
      ? { source: 'worktree' as const, worktreeId: worktreeIdOrSource, relativePath: relativePath! }
      : worktreeIdOrSource
  if (source.source === 'terminalArtifact') {
    const params = {
      worktree: `id:${source.worktreeId}`,
      absolutePath: source.absolutePath,
      grantId: source.grantId
    }
    return classifyMobileArtifact(source.absolutePath) === 'image'
      ? { method: 'files.readTerminalArtifactPreview', params }
      : { method: 'files.readTerminalArtifact', params: { ...params, forSave: false } }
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

/** A save's own read: it may start the file's stopped WSL distro, as its write does. */
function createSaveCheckRequest(source: TerminalArtifactSource): MobileFilePreviewRequest {
  return {
    method: 'files.readTerminalArtifact',
    params: {
      worktree: `id:${source.worktreeId}`,
      absolutePath: source.absolutePath,
      grantId: source.grantId,
      forSave: true
    }
  }
}

async function sendMobileFilePreviewRead(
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

function settlePreviewSend(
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
  const largeCachedHtml = await readCachedLargeHtmlPreview(client, source, options)
  if (largeCachedHtml) {
    return largeCachedHtml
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
  if (!read.accepted && isFileTooLargePreviewRefusal(read.refusal)) {
    const largeImage =
      request.method === 'files.readPreview' ||
      request.method === 'files.readTerminalArtifactPreview'
        ? mobileImageFileMedia(source)
        : null
    if (largeImage) {
      return { status: 'ready', kind: 'media', media: largeImage }
    }
  }
  return settleMobileFilePreviewRead(client, source, read, options)
}

export async function saveMobileTerminalArtifactPreview(
  client: MobileFilePreviewRpcSender,
  source: TerminalArtifactSource,
  content: string,
  options: TerminalArtifactSaveOptions = {}
): Promise<MobileFilePreviewResult | { status: 'saved' }> {
  if (source.readOnly) {
    return previewError('This file is read-only')
  }
  let writeSource = source
  if (typeof options.baseContent === 'string') {
    const verified = await verifyTerminalArtifactBaseContent(
      client,
      writeSource,
      options.baseContent,
      options
    )
    if (options.isCurrent?.() === false) {
      return previewError('Save canceled')
    }
    if (verified.status === 'error') {
      return verified.error
    }
    writeSource = verified.source
    if (verified.refreshed) {
      options.onTerminalArtifactSourceRefreshed?.(verified.source)
    }
  }
  let write = await writeTerminalArtifactPreview(client, writeSource, content)
  if (options.isCurrent?.() === false) {
    return previewError('Save canceled')
  }
  if (write.accepted) {
    return { status: 'saved' }
  }

  if (typeof options.baseContent !== 'string') {
    return previewErrorFromRefusal(write.refusal)
  }
  const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
    client,
    writeSource,
    write.refusal,
    { ...options, forSave: true }
  )
  if (!refreshed || options.isCurrent?.() === false) {
    return previewErrorFromRefusal(write.refusal)
  }
  const verified = await verifyTerminalArtifactBaseContent(client, refreshed, options.baseContent, {
    ...options,
    refreshGrant: false
  })
  if (options.isCurrent?.() === false) {
    return previewError('Save canceled')
  }
  if (verified.status === 'error') {
    return verified.error
  }
  options.onTerminalArtifactSourceRefreshed?.(refreshed)
  writeSource = verified.source
  write = await writeTerminalArtifactPreview(client, writeSource, content)
  if (!write.accepted) {
    return previewErrorFromRefusal(write.refusal)
  }
  return { status: 'saved' }
}

async function verifyTerminalArtifactBaseContent(
  client: MobileFilePreviewRpcSender,
  source: TerminalArtifactSource,
  baseContent: string,
  options: TerminalArtifactSaveOptions
): Promise<
  | { status: 'ok'; source: TerminalArtifactSource; refreshed: boolean }
  | { status: 'error'; error: MobileFilePreviewResult }
> {
  let readSource = source
  let read = await sendMobileFilePreviewRead(client, createSaveCheckRequest(readSource))
  let refreshed = false
  if (options.isCurrent?.() === false) {
    return { status: 'error', error: previewError('Save canceled') }
  }
  if (!read.accepted) {
    const nextSource = await refreshTerminalArtifactSourceAfterGrantFailure(
      client,
      readSource,
      read.refusal,
      { ...options, forSave: true }
    )
    if (!nextSource || options.isCurrent?.() === false) {
      return { status: 'error', error: previewErrorFromRefusal(read.refusal) }
    }
    readSource = nextSource
    refreshed = true
    read = await sendMobileFilePreviewRead(client, createSaveCheckRequest(readSource))
  }
  if (!read.accepted) {
    return { status: 'error', error: previewErrorFromRefusal(read.refusal) }
  }
  const latest = normalizeMobileFilePreviewResult(readSource.absolutePath, read.payload)
  if (latest.status === 'error' || latest.status === 'waiting') {
    return { status: 'error', error: latest }
  }
  if (!terminalArtifactPreviewMatchesBase(latest, baseContent)) {
    return { status: 'error', error: terminalArtifactPreviewChangedError() }
  }
  return { status: 'ok', source: readSource, refreshed }
}

async function writeTerminalArtifactPreview(
  client: MobileFilePreviewRpcSender,
  source: TerminalArtifactSource,
  content: string
): Promise<MobileFilePreviewOutcome> {
  return settlePreviewSend(
    await terminalArtifactWrite.request(client, {
      worktree: `id:${source.worktreeId}`,
      absolutePath: source.absolutePath,
      grantId: source.grantId,
      content
    }),
    terminalArtifactWrite.interpret
  )
}
