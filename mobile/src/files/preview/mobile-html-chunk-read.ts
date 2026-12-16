import {
  downloadMobileFileMedia,
  type MobileMediaDownloadTarget
} from '../media/mobile-file-media-download'
import {
  MobileMediaHostOutdatedError,
  MobileMediaTooLargeError
} from '../media/mobile-file-media-download-errors'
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

// Same ceiling as desktop document previews; the whole page is held in memory to render it.
export const MOBILE_HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024
const BINARY_PROBE_BYTES = 8192

type FileStat = { size: number; mtime: number; ctime?: number }
// Session tabs re-read on every visit; unchanged pages need not cross the link again. Holds at most the cap.
const recentPages = new Map<
  string,
  { client: MobileFilePreviewRpcSender; stat: FileStat; content: string }
>()

function rememberPage(
  key: string,
  client: MobileFilePreviewRpcSender,
  stat: FileStat,
  content: string
): void {
  recentPages.delete(key)
  recentPages.set(key, { client, stat, content })
  let held = 0
  for (const page of recentPages.values()) {
    held += page.stat.size
  }
  for (const [oldest, page] of recentPages) {
    if (held <= MOBILE_HTML_PREVIEW_MAX_BYTES) {
      break
    }
    recentPages.delete(oldest)
    held -= page.stat.size
  }
}

function sameStat(a: FileStat, b: FileStat): boolean {
  return a.size === b.size && a.mtime === b.mtime && a.ctime === b.ctime
}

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
  const key =
    'artifact' in target
      ? `artifact:${target.artifact.worktreeId}:${target.artifact.absolutePath}`
      : `worktree:${target.worktreeId}:${target.relativePath}`
  let parts: Uint8Array[] = []
  let total = 0
  let probed = 0
  // Downloads verify the final stat against this one, so it describes the content returned.
  let stat: FileStat = { size: 0, mtime: 0 }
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
          const page = recentPages.get(key)
          // Worktree ids can repeat across hosts, so a page counts only for the client that read it.
          return page?.client === client && sameStat(page.stat, current) ? page.content : null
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
    rememberPage(key, client, stat, content)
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

/** The preview a single read gives, swapping a cut-off or refused HTML page for the whole file. */
export async function settleMobileFilePreviewRead(
  client: MobileFilePreviewRpcSender,
  source:
    | { source: 'worktree'; worktreeId: string; relativePath: string }
    | MobileTerminalArtifactPreviewSource,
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
    const chunked = await readMobileHtmlFileViaChunks(
      client,
      source.source === 'terminalArtifact'
        ? { source: 'terminalArtifact', artifact: source }
        : { worktreeId: source.worktreeId, relativePath: source.relativePath },
      {
        isCurrent: options.isCurrent,
        refreshTerminalArtifactSource: async (artifact, refusal, signal) => {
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
    )
    if (chunked.status === 'unavailable') {
      return result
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
  } catch (error) {
    // The single read already gave a usable cut-off page; only a refused read has nothing to show.
    return read.accepted || options.isCurrent?.() === false
      ? result
      : previewError(error instanceof Error ? error.message : '')
  }
}
