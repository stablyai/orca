// Async bounded, racy-stat-safe Antigravity Swarm state store with incremental board tailing,
// backward paging, member transcript drill-down, and safe chunked frame reads.

import { extractSwarmMemberTranscriptEntries } from '../../shared/antigravity-swarm/antigravity-swarm-transcript-summary'
import type {
  AntigravitySwarmMemberTranscriptResult,
  AntigravitySwarmMessagesResult,
  AntigravitySwarmReadFrameResult,
  AntigravitySwarmReadResult
} from '../../shared/antigravity-swarm/antigravity-swarm-types'
import { openValidatedSwarmFrame, readSwarmFrameChunk } from './antigravity-swarm-contained-io'
import { RacyStatTextCache, readBoundedTranscriptLines } from './antigravity-swarm-file-io'
import { IncrementalJsonlReader } from './antigravity-swarm-jsonl-tail'
import {
  resolveBrainSubpath,
  SWARM_MAX_FRAME_BYTES,
  type LocatedSwarm
} from './antigravity-swarm-paths'
import {
  fitEarlierMessagesToBudget,
  payloadFitsByteBudget,
  SWARM_DEFAULT_REPLY_BUDGET_BYTES,
  trimSnapshotMessagesToBudget
} from './antigravity-swarm-reply-budget'
import { buildSwarmSnapshotState, type CachedViewEntry } from './antigravity-swarm-snapshot-builder'
import { MAX_VIEW_CACHE_ENTRIES } from './antigravity-swarm-snapshot-io'
import { TranscriptSummaryCache } from './antigravity-swarm-transcript-cache'

export type AntigravitySwarmStoreLimits = {
  maxTextEntries?: number
  maxBoardBytes?: number
  maxBoardEntries?: number
  maxViewEntries?: number
  maxTranscriptEntries?: number
}

export class AntigravitySwarmStore {
  private readonly textCache: RacyStatTextCache
  private readonly boardReader: IncrementalJsonlReader
  private readonly viewCache = new Map<string, CachedViewEntry>()
  private readonly transcriptCache: TranscriptSummaryCache
  private readonly maxViewEntries: number

  constructor(limits: AntigravitySwarmStoreLimits = {}) {
    this.textCache = new RacyStatTextCache(limits.maxTextEntries ?? 512)
    this.boardReader = new IncrementalJsonlReader(limits.maxBoardBytes, limits.maxBoardEntries)
    this.transcriptCache = new TranscriptSummaryCache(limits.maxTranscriptEntries)
    this.maxViewEntries = Math.max(1, limits.maxViewEntries ?? MAX_VIEW_CACHE_ENTRIES)
  }

  getCacheStats(): { boards: number; boardBytes: number; views: number; transcripts: number } {
    return {
      boards: this.boardReader.getCachedEntryCount(),
      boardBytes: this.boardReader.getCachedBytes(),
      views: this.viewCache.size,
      transcripts: this.transcriptCache.getCachedEntryCount()
    }
  }

  private snapshotDeps() {
    return {
      textCache: this.textCache,
      boardReader: this.boardReader,
      viewCache: this.viewCache,
      transcriptCache: this.transcriptCache,
      maxViewEntries: this.maxViewEntries
    }
  }

  async readSwarm(
    located: LocatedSwarm,
    options: {
      etag?: string
      tail?: number
      sinceSeq?: number
      knownCount?: number
      rosterKey?: string
      includeRaw?: boolean
      maxReplyBytes?: number
      now?: number
    } = {}
  ): Promise<AntigravitySwarmReadResult> {
    const state = await buildSwarmSnapshotState(
      this.snapshotDeps(),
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
    const replyBudget = options.maxReplyBytes ?? SWARM_DEFAULT_REPLY_BUDGET_BYTES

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
          const deltaResult: AntigravitySwarmReadResult = {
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
          if (payloadFitsByteBudget(deltaResult, replyBudget)) {
            return deltaResult
          }
        }
      }
    }

    const tail =
      typeof options.tail === 'number' && Number.isInteger(options.tail) && options.tail > 0
        ? Math.min(1000, options.tail)
        : 0
    const startOffset = tail > 0 && allMessages.length > tail ? allMessages.length - tail : 0
    const rawPart = options.includeRaw ? { raw: rawFiles } : {}
    const trimmed = trimSnapshotMessagesToBudget(
      snapshot,
      allMessages,
      startOffset,
      replyBudget,
      (candidate) => ({
        ok: true,
        status: 'snapshot',
        etag: snapshot.etag,
        rosterKey: snapshot.rosterKey,
        snapshot: candidate,
        ...rawPart
      })
    )
    if (!trimmed.fits) {
      return { ok: false, error: 'unavailable' }
    }

    return {
      ok: true,
      status: 'snapshot',
      etag: snapshot.etag,
      rosterKey: snapshot.rosterKey,
      snapshot: trimmed.snapshot,
      ...rawPart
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
      maxReplyBytes?: number
    }
  ): Promise<AntigravitySwarmMessagesResult> {
    const state = await buildSwarmSnapshotState(this.snapshotDeps(), located, Date.now())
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
    if (query.fromSeq !== undefined && query.fromSeq > 0) {
      const idx = all.findIndex((m) => m.seq === query.fromSeq)
      if (idx === -1 || idx >= query.before) {
        return { ok: true, notFound: true, rosterKey }
      }
    }
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? 200)))
    const maxReplyBytes = query.maxReplyBytes ?? SWARM_DEFAULT_REPLY_BUDGET_BYTES
    const buildPageReply = (offset: number, messages: typeof all) => ({
      ok: true as const,
      rosterKey,
      offset,
      before: query.before,
      totalMessages: all.length,
      messages
    })
    const page = fitEarlierMessagesToBudget(all, query.before, limit, maxReplyBytes, buildPageReply)
    if (!page.fits) {
      return { ok: false, error: 'unavailable' }
    }
    return buildPageReply(page.start, page.messages)
  }

  async readMemberTranscript(
    located: LocatedSwarm,
    query: { memberName: string; limit?: number; beforeStep?: number; now?: number }
  ): Promise<AntigravitySwarmMemberTranscriptResult> {
    const state = await buildSwarmSnapshotState(
      this.snapshotDeps(),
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
    const state = await buildSwarmSnapshotState(this.snapshotDeps(), located, Date.now())
    if (!state) {
      return { ok: false, error: 'not_found' }
    }
    const maxAllowed = Math.min(query.maxBytes ?? SWARM_MAX_FRAME_BYTES, SWARM_MAX_FRAME_BYTES)
    const opened = await openValidatedSwarmFrame(
      located.brainDir,
      query.framePath,
      state.listedFramePaths,
      maxAllowed
    )
    if (!opened.ok) {
      return opened
    }
    return readSwarmFrameChunk(opened, query)
  }
}

export const antigravitySwarmStore = new AntigravitySwarmStore()
