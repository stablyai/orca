import {
  downloadMobileFileMedia,
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError,
  type MobileMediaDownloadTarget,
  type MobileMediaStat
} from '../media/mobile-file-media-download'
import type { MobileFilePreviewRpcSender } from './mobile-file-preview-operations'
import {
  isFileTooLargePreviewRefusal,
  normalizeMobileFilePreviewResult,
  previewError,
  previewErrorFromRefusal,
  type MobileFilePreviewResult
} from './mobile-file-preview-response'
import { classifyMobileArtifact } from './mobile-artifact-kind'
import {
  refreshTerminalArtifactSourceAfterGrantFailure,
  type MobileTerminalArtifactPreviewSource,
  type TerminalArtifactRetryOptions
} from '../terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import { pairedE2EENativeCodec } from '../../transport/encryption/paired-e2ee-native-codec'
import type { RpcFailure } from '../../transport/rpc/rpc-wire-types'
import {
  cachedHtmlPageContent,
  isCachedHtmlPagePastSingleRead,
  MOBILE_HTML_PREVIEW_MAX_BYTES,
  recentHtmlPageKey,
  rememberHtmlPage
} from './mobile-html-page-cache'

const BINARY_PROBE_BYTES = 8192

export type MobileHtmlChunkReadResult =
  | { status: 'ready'; content: string; byteLength: number }
  | { status: 'unavailable' }

/** Reads a whole HTML file over stat + 384 KiB chunks; 'unavailable' on old hosts or past the cap. */
export async function readMobileHtmlFileViaChunks(
  client: MobileFilePreviewRpcSender,
  target: MobileMediaDownloadTarget,
  options: Pick<TerminalArtifactRetryOptions, 'isCurrent'> & {
    refreshTerminalArtifactSource?: (
      source: MobileTerminalArtifactPreviewSource,
      refusal: RpcFailure['error'],
      signal?: AbortSignal
    ) => Promise<MobileTerminalArtifactPreviewSource | null>
  } = {}
): Promise<MobileHtmlChunkReadResult> {
  const controller = new AbortController()
  const abortWhenStale = () => {
    if (options.isCurrent?.() === false) {
      controller.abort()
    }
  }
  const key = recentHtmlPageKey(target)
  let parts: Uint8Array[] = []
  let total = 0
  let probed = 0
  // Downloads verify the final stat against this one, so it describes the content returned.
  let stat: MobileMediaStat = { size: 0, mtime: 0 }
  try {
    const content = await downloadMobileFileMedia(
      client,
      target,
      {
        append(bytes) {
          parts.push(bytes)
          total += bytes.byteLength
        },
        finish() {
          const joined = new Uint8Array(total)
          let offset = 0
          for (const part of parts) {
            joined.set(part, offset)
            offset += part.byteLength
          }
          parts = []
          return (
            pairedE2EENativeCodec()?.decodeUtf8(joined) ??
            new TextDecoder('utf-8', { ignoreBOM: true }).decode(joined)
          )
        },
        dispose() {
          parts = []
        }
      },
      controller.signal,
      abortWhenStale,
      {
        maxBytes: MOBILE_HTML_PREVIEW_MAX_BYTES,
        allowEmpty: true,
        reuseCached(current) {
          stat = current
          return cachedHtmlPageContent(key, client, current)
        },
        onChunk(bytes) {
          // A terminal artifact was refused before any byte was seen, so check it is text here.
          const end = Math.min(bytes.byteLength, BINARY_PROBE_BYTES - probed)
          if (end > 0 && bytes.subarray(0, end).includes(0)) {
            throw new Error('binary_file')
          }
          probed += Math.max(end, 0)
        },
        refreshTerminalArtifactSource: options.refreshTerminalArtifactSource
      }
    )
    rememberHtmlPage(key, client, stat, content)
    return { status: 'ready', content, byteLength: stat.size }
  } catch (error) {
    if (
      error instanceof MobileMediaHostOutdatedError ||
      error instanceof MobileMediaTooLargeError
    ) {
      return { status: 'unavailable' }
    }
    throw error
  }
}

type MobileHtmlPreviewSource =
  | { source: 'worktree'; worktreeId: string; relativePath: string }
  | MobileTerminalArtifactPreviewSource

function htmlPreviewTarget(source: MobileHtmlPreviewSource): MobileMediaDownloadTarget {
  return source.source === 'terminalArtifact'
    ? { source: 'terminalArtifact', artifact: source }
    : { worktreeId: source.worktreeId, relativePath: source.relativePath }
}

function terminalArtifactGrantRefresher(
  client: MobileFilePreviewRpcSender,
  options: TerminalArtifactRetryOptions
) {
  return async (
    artifact: MobileTerminalArtifactPreviewSource,
    refusal: RpcFailure['error'],
    signal?: AbortSignal
  ) => {
    const refreshed = await refreshTerminalArtifactSourceAfterGrantFailure(
      client,
      artifact,
      refusal,
      { ...options, signal }
    )
    if (refreshed && options.isCurrent?.() !== false) {
      options.onTerminalArtifactSourceRefreshed?.(refreshed)
    }
    return refreshed
  }
}

/** The whole page as a read-only preview; null when the host cannot serve it (old host or past the cap). */
async function readMobileHtmlPreviewViaChunks(
  client: MobileFilePreviewRpcSender,
  target: MobileMediaDownloadTarget,
  options: TerminalArtifactRetryOptions
): Promise<MobileFilePreviewResult | null> {
  const chunked = await readMobileHtmlFileViaChunks(client, target, {
    isCurrent: options.isCurrent,
    refreshTerminalArtifactSource: terminalArtifactGrantRefresher(client, options)
  })
  if (chunked.status === 'unavailable') {
    return null
  }
  if (chunked.byteLength === 0) {
    return { status: 'empty', kind: 'html' }
  }
  // Read-only: the phone's editor and save checks work on a single read, which stops at 512 KiB.
  return {
    status: 'ready',
    kind: 'html',
    content: chunked.content,
    truncated: false,
    byteLength: chunked.byteLength,
    readOnly: true
  }
}

/** Skips the 512 KiB single read for a cached page still past it; the chunk read reuses the page when unchanged. */
export async function readCachedLargeHtmlPreview(
  client: MobileFilePreviewRpcSender,
  source: MobileHtmlPreviewSource,
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileFilePreviewResult | null> {
  const path = source.source === 'terminalArtifact' ? source.absolutePath : source.relativePath
  const target = htmlPreviewTarget(source)
  if (
    classifyMobileArtifact(path) !== 'html' ||
    !(await isCachedHtmlPagePastSingleRead(client, target, options.isCurrent))
  ) {
    return null
  }
  try {
    return await readMobileHtmlPreviewViaChunks(client, target, options)
  } catch (error) {
    // Null lets the caller's single read answer, as it does for a page that was never cached.
    return options.isCurrent?.() === false
      ? previewError(error instanceof Error ? error.message : '')
      : null
  }
}

/** The preview a single read gives, swapping a cut-off or refused HTML page for the whole file. */
export async function settleMobileFilePreviewRead(
  client: MobileFilePreviewRpcSender,
  source: MobileHtmlPreviewSource,
  read: { accepted: true; payload: unknown } | { accepted: false; refusal: RpcFailure['error'] },
  options: TerminalArtifactRetryOptions = {}
): Promise<MobileFilePreviewResult> {
  const path = source.source === 'terminalArtifact' ? source.absolutePath : source.relativePath
  const result = read.accepted
    ? normalizeMobileFilePreviewResult(path, read.payload)
    : previewErrorFromRefusal(read.refusal)
  const cutOff = read.accepted
    ? result.status === 'ready' && result.kind === 'html' && result.truncated
    : isFileTooLargePreviewRefusal(read.refusal)
  if (!cutOff || classifyMobileArtifact(path) !== 'html' || options.isCurrent?.() === false) {
    return result
  }
  try {
    return (
      (await readMobileHtmlPreviewViaChunks(client, htmlPreviewTarget(source), options)) ?? result
    )
  } catch (error) {
    // The single read already gave a usable cut-off page; only a refused read has nothing to show.
    return read.accepted || options.isCurrent?.() === false
      ? result
      : previewError(error instanceof Error ? error.message : '')
  }
}
