import { randomBytes } from 'node:crypto'
import type { RuntimeMediaStreamGrant } from '#shared/file-preview/runtime-media-stream'
import type { RuntimeFileReadChunkResult } from '#shared/file-content/runtime-file-read'

type MediaFileStat = { size: number; isDirectory: boolean; mtime: number; ctime?: number }

/** Reads that re-run the runtime's own file access checks on every call. */
export type RuntimeMediaSource = {
  stat: () => Promise<MediaFileStat>
  readChunk: (offset: number, length: number) => Promise<RuntimeFileReadChunkResult>
}

type RuntimeMediaStream = {
  clientId: string
  deviceId: string
  key: string
  version: string
  mimeType: string
  source: RuntimeMediaSource
  expiresAt: number
  /** Set while the client is disconnected. */
  graceEndsAt?: number
}

export type OpenedRuntimeMediaStream = {
  mimeType: string
  size: number
  read: (offset: number, length: number) => Promise<Uint8Array>
}

const STREAM_IDLE_TTL_MS = 12 * 60 * 60 * 1000
// Why: a dropped socket reconnects within seconds, and the playing video must keep its URL.
const DISCONNECT_GRACE_MS = 30_000
const MAX_STREAMS_PER_CLIENT = 64

const versionOf = (stat: MediaFileStat): string => `${stat.size}:${stat.mtime}:${stat.ctime ?? ''}`

/** Unguessable, revocable URLs that let a paired browser play one file by HTTP range. */
export class RuntimeMediaStreams {
  private readonly streams = new Map<string, RuntimeMediaStream>()
  // Device ids are never reused, so an open that outlasts its pairing is refused too.
  private readonly revokedDevices = new Set<string>()

  async open({
    signal,
    ...args
  }: {
    clientId: string
    deviceId: string
    key: string
    mimeType: string
    source: RuntimeMediaSource
    /** Aborts when the requesting socket closes. */
    signal?: AbortSignal
  }): Promise<RuntimeMediaStreamGrant> {
    const stat = await args.source.stat()
    if (signal?.aborted || this.revokedDevices.has(args.deviceId)) {
      throw new Error('media_stream_unavailable')
    }
    if (stat.isDirectory) {
      throw new Error('Cannot stream a directory')
    }
    this.prune()
    const version = versionOf(stat)
    const expiresAt = Date.now() + STREAM_IDLE_TTL_MS
    for (const [token, stream] of this.streams) {
      if (stream.clientId !== args.clientId || stream.key !== args.key) {
        continue
      }
      if (stream.version === version) {
        // Why: the same bytes keep their URL, so a reload does not restart the player.
        this.streams.delete(token)
        this.streams.set(token, {
          ...stream,
          source: args.source,
          expiresAt,
          graceEndsAt: undefined
        })
        return { token, mimeType: stream.mimeType, size: stat.size }
      }
      this.streams.delete(token)
    }
    const owned = [...this.streams].filter(([, stream]) => stream.clientId === args.clientId)
    for (const [token] of owned.slice(0, Math.max(0, owned.length - MAX_STREAMS_PER_CLIENT + 1))) {
      this.streams.delete(token)
    }
    const token = randomBytes(32).toString('base64url')
    this.streams.set(token, { ...args, version, expiresAt })
    return { token, mimeType: args.mimeType, size: stat.size }
  }

  /** Null when the URL expired, was revoked, or its file changed. */
  async resolve(token: string): Promise<OpenedRuntimeMediaStream | null> {
    const stream = this.streams.get(token)
    if (!stream || !this.isLive(token)) {
      this.streams.delete(token)
      return null
    }
    const { source } = stream
    const stat = await this.statUnchanged(token, stream)
    if (!stat || !this.isLive(token)) {
      return null
    }
    return {
      mimeType: stream.mimeType,
      size: stat.size,
      read: async (offset, length) => {
        if (!this.isLive(token)) {
          throw new Error('media_stream_revoked')
        }
        const chunk = await source.readChunk(offset, length)
        // Why after: each read opens the path again, so it may have met a replaced file.
        if (!(await this.statUnchanged(token, stream, chunk)) || !this.isLive(token)) {
          throw new Error('media_stream_revoked')
        }
        return Buffer.from(chunk.contentBase64, 'base64')
      }
    }
  }

  /** The client's last socket closed. */
  releaseClient(clientId: string): void {
    const graceEndsAt = Date.now() + DISCONNECT_GRACE_MS
    for (const stream of this.streams.values()) {
      if (stream.clientId === clientId) {
        stream.graceEndsAt ??= graceEndsAt
      }
    }
  }

  /** The client signed in again: URLs still within the grace keep their full life. */
  resumeClient(clientId: string): void {
    this.prune()
    for (const stream of this.streams.values()) {
      if (stream.clientId === clientId) {
        stream.graceEndsAt = undefined
      }
    }
  }

  /** The device was unpaired: its URLs end now, without the reconnect grace. */
  revokeDevice(deviceId: string): void {
    this.revokedDevices.add(deviceId)
    for (const [token, stream] of this.streams) {
      if (stream.deviceId === deviceId) {
        this.streams.delete(token)
      }
    }
  }

  private async statUnchanged(
    token: string,
    stream: RuntimeMediaStream,
    chunk?: RuntimeFileReadChunkResult
  ): Promise<MediaFileStat | null> {
    const stat = await stream.source.stat().catch(() => null)
    // The file handle can differ from the path by the time stat runs.
    if (
      stat &&
      versionOf(stat) === stream.version &&
      (chunk?.size === undefined || chunk.size === stat.size) &&
      (chunk?.mtime === undefined || chunk.mtime === stat.mtime) &&
      (chunk?.ctime === undefined || stat.ctime === undefined || chunk.ctime === stat.ctime)
    ) {
      return stat
    }
    // Why: a lapsed file grant leaves the bytes unchanged, and the player only reloads on a new URL.
    // A reopen during the check replaced the stream, and its URL stays.
    if (this.streams.get(token) === stream) {
      this.streams.delete(token)
    }
    return null
  }

  private isLive(token: string): boolean {
    const stream = this.streams.get(token)
    return !!stream && Math.min(stream.expiresAt, stream.graceEndsAt ?? Infinity) > Date.now()
  }

  private prune(): void {
    for (const token of this.streams.keys()) {
      if (!this.isLive(token)) {
        this.streams.delete(token)
      }
    }
  }
}

/** One per process: the RPC server mints and its HTTP listener serves. */
export const runtimeMediaStreams = new RuntimeMediaStreams()
