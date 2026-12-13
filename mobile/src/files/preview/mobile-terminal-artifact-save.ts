import { terminalArtifactPreviewMatchesBase } from './mobile-file-preview-editability'
import {
  terminalArtifactWrite,
  type MobileFilePreviewRpcSender
} from './mobile-file-preview-operations'
import {
  createMobileFilePreviewRequest,
  sendMobileFilePreviewRead,
  settlePreviewSend,
  type MobileFilePreviewOutcome
} from './mobile-file-preview-request'
import {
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

type TerminalArtifactSource = MobileTerminalArtifactPreviewSource
type TerminalArtifactSaveOptions = TerminalArtifactRetryOptions & {
  baseContent?: string
  isCurrent?: () => boolean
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
    options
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
  let read = await sendMobileFilePreviewRead(client, createMobileFilePreviewRequest(readSource))
  let refreshed = false
  if (options.isCurrent?.() === false) {
    return { status: 'error', error: previewError('Save canceled') }
  }
  if (!read.accepted) {
    const nextSource = await refreshTerminalArtifactSourceAfterGrantFailure(
      client,
      readSource,
      read.refusal,
      options
    )
    if (!nextSource || options.isCurrent?.() === false) {
      return { status: 'error', error: previewErrorFromRefusal(read.refusal) }
    }
    readSource = nextSource
    refreshed = true
    read = await sendMobileFilePreviewRead(client, createMobileFilePreviewRequest(readSource))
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
