import {
  downloadMobileFileMedia,
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError,
  type MobileMediaDownloadOptions,
  type MobileMediaDownloadTarget
} from '../media/mobile-file-media-download'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import { previewError, type MobileFilePreviewResult } from './mobile-file-preview-response'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource,
  type TerminalArtifactRetryOptions
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import { pairedE2EENativeCodec } from '../../transport/encryption/paired-e2ee-native-codec'

const BINARY_PROBE_BYTES = 8192

export const MOBILE_HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024

export type MobileHtmlChunkReadResult =
  | { status: 'ready'; content: string; byteLength: number }
  | { status: 'empty' }
  | { status: 'unavailable' }

export async function readMobileHtmlFileViaChunks(
  client: MobileFilePreviewRpcSender,
  target: MobileMediaDownloadTarget,
  options: {
    signal?: AbortSignal
    isCurrent?: () => boolean
    refreshTerminalArtifactSource?: MobileMediaDownloadOptions['refreshTerminalArtifactSource']
  } = {}
): Promise<MobileHtmlChunkReadResult> {
  const controller = new AbortController()
  const onExternalAbort = () => controller.abort()
  options.signal?.addEventListener('abort', onExternalAbort, { once: true })
  if (options.signal?.aborted) {
    controller.abort()
  }

  const parts: Uint8Array[] = []
  let totalBytes = 0
  let probedBytes = 0
  let completedSize = 0

  try {
    const content = await downloadMobileFileMedia(
      client,
      target,
      () => ({
        append(bytes) {
          parts.push(bytes)
          totalBytes += bytes.byteLength
        },
        finish() {
          const joined = new Uint8Array(totalBytes)
          let offset = 0
          for (const part of parts) {
            joined.set(part, offset)
            offset += part.byteLength
          }
          parts.length = 0
          return (
            pairedE2EENativeCodec()?.decodeUtf8(joined) ??
            new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(joined)
          )
        },
        dispose() {
          parts.length = 0
          totalBytes = 0
        }
      }),
      controller.signal,
      () => {
        if (options.isCurrent?.() === false) {
          controller.abort()
        }
      },
      {
        maxBytes: MOBILE_HTML_PREVIEW_MAX_BYTES,
        allowEmpty: true,
        onChunk(bytes) {
          if (options.isCurrent?.() === false) {
            controller.abort()
            return
          }
          if (probedBytes >= BINARY_PROBE_BYTES) {
            return
          }
          const limit = Math.min(bytes.byteLength, BINARY_PROBE_BYTES - probedBytes)
          for (let index = 0; index < limit; index += 1) {
            if (bytes[index] === 0) {
              throw new Error('binary_file')
            }
          }
          probedBytes += limit
        },
        onCompletedStat(stat) {
          completedSize = stat.size
        },
        refreshTerminalArtifactSource: options.refreshTerminalArtifactSource
      }
    )

    if (completedSize === 0 || content.length === 0) {
      return { status: 'empty' }
    }
    return { status: 'ready', content, byteLength: completedSize }
  } catch (error) {
    if (
      error instanceof MobileMediaHostOutdatedError ||
      error instanceof MobileMediaTooLargeError
    ) {
      return { status: 'unavailable' }
    }
    throw error
  } finally {
    options.signal?.removeEventListener('abort', onExternalAbort)
  }
}

export async function loadChunkedHtmlFilePreview(
  client: MobileFilePreviewRpcSender,
  source:
    | { source: 'worktree'; worktreeId: string; relativePath: string }
    | MobileTerminalArtifactPreviewSource,
  fallback: MobileFilePreviewResult,
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileFilePreviewResult> {
  if (options.isCurrent?.() === false) {
    return fallback
  }
  try {
    const target: MobileMediaDownloadTarget =
      source.source === 'terminalArtifact'
        ? { source: 'terminalArtifact', artifact: source }
        : { worktreeId: source.worktreeId, relativePath: source.relativePath }
    const chunked = await readMobileHtmlFileViaChunks(client, target, {
      isCurrent: options.isCurrent,
      refreshTerminalArtifactSource: async (artifact, refusal, signal) => {
        const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
          client,
          artifact,
          refusal,
          { ...options, signal }
        )
        if (refreshed && options.isCurrent?.() !== false && !signal?.aborted) {
          options.onTerminalArtifactSourceRefreshed?.(refreshed)
        }
        return refreshed
      }
    })
    if (chunked.status === 'ready') {
      return {
        status: 'ready',
        kind: 'html',
        content: chunked.content,
        truncated: false,
        byteLength: chunked.byteLength
      }
    }
    if (chunked.status === 'empty') {
      return { status: 'empty', kind: 'html' }
    }
    return fallback
  } catch (error) {
    if (options.isCurrent?.() === false) {
      return fallback
    }
    return previewError(error instanceof Error ? error.message : '')
  }
}
