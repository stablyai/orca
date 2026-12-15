// Async bounded, racy-stat-safe Antigravity Swarm state store with incremental board tailing,
// backward paging, member transcript drill-down, and safe chunked frame reads.

import { open, type FileHandle } from 'node:fs/promises'
import { extractSwarmMemberTranscriptEntries } from '../../shared/antigravity-swarm/antigravity-swarm-transcript-summary'
import type {
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadFrameResult,
  AntigravitySwarmReadResult,
  SwarmSnapshot
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import { RacyStatTextCache, readBoundedTranscriptLines } from './antigravity-swarm-file-io'
import { IncrementalJsonlReader } from './antigravity-swarm-jsonl-tail'
import {
  resolveBrainSubpath,
  SWARM_MAX_FRAME_BYTES,
  validateSwarmFramePath,
  type LocatedSwarm
} from './antigravity-swarm-paths'
import { buildSwarmSnapshotState, type CachedViewEntry } from './antigravity-swarm-snapshot-builder'

export class AntigravitySwarmStore {
  private readonly textCache = new RacyStatTextCache(512)
  private readonly boardReader = new IncrementalJsonlReader()
  private readonly viewCache = new Map<string, CachedViewEntry>()

  async readSwarm(
    located: LocatedSwarm,
    options: {
      etag?: string
      tail?: number
      sinceSeq?: number
      knownCount?: number
      rosterKey?: string
      includeRaw?: boolean
      now?: number
    } = {}
  ): Promise<AntigravitySwarmReadResult> {
    const state = await buildSwarmSnapshotState(
      { textCache: this.textCache, boardReader: this.boardReader, viewCache: this.viewCache },
      located,
      options.now ?? Date.now()
    )
    if (!state) {
      return { ok: true, status: 'none' }
    }
    const { snapshot, allMessages, rawFiles } = state
    if (options.etag && options.etag === snapshot.etag) {
      return { ok: true, status: 'unchanged', etag: snapshot.etag, rosterKey: snapshot.rosterKey }
    }

    const canCheckDelta =
      options.rosterKey !== undefined &&
      options.rosterKey === snapshot.rosterKey &&
      options.sinceSeq !== undefined &&
      options.knownCount !== undefined &&
      Number.isInteger(options.sinceSeq) &&
      Number.isInteger(options.knownCount) &&
      options.sinceSeq >= 0 &&
      options.knownCount >= 0

    if (canCheckDelta) {
      const known = options.knownCount ?? 0
      const since = options.sinceSeq ?? 0
      const prefixMatches =
        (known === 0 && since === 0 && allMessages.length === 0) ||
        (known > 0 && known <= allMessages.length && allMessages[known - 1]?.seq === since)
      if (prefixMatches) {
        const appended = allMessages.slice(known)
        if (!appended.some((m) => m.control !== undefined)) {
          return {
            ok: true,
            status: 'delta',
            etag: snapshot.etag,
            rosterKey: snapshot.rosterKey,
            delta: {
              since,
              head: snapshot.head,
              etag: snapshot.etag,
              rosterKey: snapshot.rosterKey,
              members: snapshot.members,
              messages: appended,
              totalMessages: snapshot.totalMessages,
              nonControlCount: snapshot.nonControlCount,
              edges: snapshot.edges,
              narrator: snapshot.narrator,
              narratorState: snapshot.narratorState,
              view: snapshot.view,
              viewError: snapshot.viewError,
              viewMtime: snapshot.viewMtime,
              plan: snapshot.plan,
              frames: snapshot.frames,
              systemAttention: snapshot.systemAttention
            },
            ...(options.includeRaw ? { raw: rawFiles } : {})
          }
        }
      }
    }

    const tail =
      typeof options.tail === 'number' && Number.isInteger(options.tail) && options.tail > 0
        ? Math.min(1000, options.tail)
        : 0
    const startOffset = tail > 0 && allMessages.length > tail ? allMessages.length - tail : 0
    const tailedSnapshot: SwarmSnapshot =
      startOffset > 0
        ? { ...snapshot, messages: allMessages.slice(startOffset), messagesOffset: startOffset }
        : snapshot

    return {
      ok: true,
      status: 'snapshot',
      etag: snapshot.etag,
      rosterKey: snapshot.rosterKey,
      snapshot: tailedSnapshot,
      ...(options.includeRaw ? { raw: rawFiles } : {})
    }
  }

  async readEarlierMessages(
    located: LocatedSwarm,
    query: {
      rosterKey: string
      before: number
      beforeSeq: number
      limit?: number
      fromSeq?: number
    }
  ): Promise<AntigravitySwarmMessagesResult> {
    const state = await buildSwarmSnapshotState(
      { textCache: this.textCache, boardReader: this.boardReader, viewCache: this.viewCache },
      located,
      Date.now()
    )
    if (!state) {
      return { ok: true, stale: true, rosterKey: '' }
    }
    const rosterKey = state.snapshot.rosterKey
    const all = state.allMessages
    if (
      !query.rosterKey ||
      query.rosterKey !== rosterKey ||
      query.before <= 0 ||
      query.before >= all.length ||
      all[query.before]?.seq !== query.beforeSeq
    ) {
      return { ok: true, stale: true, rosterKey }
    }
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? 200)))
    let start = Math.max(0, query.before - limit)
    if (query.fromSeq !== undefined && query.fromSeq > 0) {
      const idx = all.findIndex((m) => m.seq === query.fromSeq)
      if (idx === -1 || idx >= query.before) {
        return { ok: true, notFound: true, rosterKey }
      }
      start = Math.max(0, query.before - Math.ceil((query.before - idx) / limit) * limit)
    }
    return {
      ok: true,
      rosterKey,
      offset: start,
      before: query.before,
      totalMessages: all.length,
      messages: all.slice(start, query.before)
    }
  }

  async readMemberTranscript(
    located: LocatedSwarm,
    query: { memberName: string; limit?: number; beforeStep?: number; now?: number }
  ): Promise<AntigravitySwarmMemberTranscriptResult> {
    const state = await buildSwarmSnapshotState(
      { textCache: this.textCache, boardReader: this.boardReader, viewCache: this.viewCache },
      located,
      query.now ?? Date.now()
    )
    if (!state) {
      return { ok: false, error: 'session_not_found' }
    }
    const member = state.snapshot.members.find((m) => m.name === query.memberName)
    if (!member) {
      return { ok: false, error: 'member_not_found' }
    }
    const trPath = member.conversationId
      ? resolveBrainSubpath(
          located.brainDir,
          member.conversationId,
          '.system_generated',
          'logs',
          'transcript.jsonl'
        )
      : null
    const read = trPath ? await readBoundedTranscriptLines(located.brainDir, trPath) : null
    const extracted = extractSwarmMemberTranscriptEntries(read?.lines ?? [], {
      limit: query.limit,
      beforeStep: query.beforeStep
    })
    return {
      ok: true,
      memberName: member.name,
      conversationId: member.conversationId,
      ...(member.model ? { model: member.model } : {}),
      status: member.status,
      totalSteps: extracted.totalSteps,
      entries: extracted.entries,
      hasMore: extracted.hasMore
    }
  }

  async readFrame(
    located: LocatedSwarm,
    query: { framePath: string; offset?: number; maxBytes?: number; windowBytes?: number }
  ): Promise<AntigravitySwarmReadFrameResult> {
    const state = await buildSwarmSnapshotState(
      { textCache: this.textCache, boardReader: this.boardReader, viewCache: this.viewCache },
      located,
      Date.now()
    )
    if (!state) {
      return { ok: false, error: 'not_found' }
    }
    const validated = await validateSwarmFramePath(
      located.brainDir,
      query.framePath,
      state.listedFramePaths
    )
    if (!validated.ok) {
      return validated
    }
    const maxAllowed = Math.min(query.maxBytes ?? SWARM_MAX_FRAME_BYTES, SWARM_MAX_FRAME_BYTES)
    if (validated.size > maxAllowed) {
      return { ok: false, error: 'too_large' }
    }
    const offset = Math.max(0, Math.floor(query.offset ?? 0))
    if (offset > 0 && offset >= validated.size) {
      return { ok: false, error: 'not_found' }
    }
    const windowCap =
      query.windowBytes !== undefined && query.windowBytes > 0 ? query.windowBytes : validated.size
    const chunkLen = Math.max(0, Math.min(validated.size - offset, windowCap))
    let handle: FileHandle | null = null
    try {
      handle = await open(validated.realPath, 'r')
      const buf = Buffer.allocUnsafe(chunkLen)
      let readTotal = 0
      while (readTotal < chunkLen) {
        const { bytesRead } = await handle.read(
          buf,
          readTotal,
          chunkLen - readTotal,
          offset + readTotal
        )
        if (bytesRead <= 0) {
          break
        }
        readTotal += bytesRead
      }
      return {
        ok: true,
        mimeType: validated.mimeType,
        base64: buf.subarray(0, readTotal).toString('base64'),
        byteOffset: offset,
        totalBytes: validated.size,
        complete: offset + readTotal >= validated.size
      }
    } catch {
      return { ok: false, error: 'not_found' }
    } finally {
      if (handle) {
        await handle.close().catch(() => {})
      }
    }
  }
}

export const antigravitySwarmStore = new AntigravitySwarmStore()
