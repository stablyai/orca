// Bounded racy-stat-safe cache of member transcript summaries keyed by verified file identity and
// undelivered stop notices, avoiding repeated 2 MiB transcript reads on unchanged polls.

import { createHash } from 'node:crypto'
import {
  summarizeSwarmTranscriptLines,
  type SwarmTranscriptSummary
} from '../../shared/antigravity-swarm/antigravity-swarm-transcript-summary'
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat
} from './antigravity-racy-stat'
import { openContainedFileInBrain } from './antigravity-swarm-contained-io'
import {
  readBoundedTranscriptLinesFromHandle,
  readUndeliveredStopNotices
} from './antigravity-swarm-file-io'
import { isValidSwarmConversationId, resolveBrainSubpath } from './antigravity-swarm-paths'

const DEFAULT_MAX_SUMMARY_ENTRIES = 512

type CachedTranscriptSummary = {
  ino: number
  dev: number
  stat: CachedFileStat
  stopsKey: string
  summary: SwarmTranscriptSummary
  key: string
}

export class TranscriptSummaryCache {
  private readonly entries = new Map<string, CachedTranscriptSummary>()
  private readonly maxEntries: number

  constructor(maxEntries = DEFAULT_MAX_SUMMARY_ENTRIES) {
    this.maxEntries = Math.max(1, maxEntries)
  }

  getCachedEntryCount(): number {
    return this.entries.size
  }

  async summarize(
    brainDir: string,
    convId: string
  ): Promise<{ summary: SwarmTranscriptSummary | null; key: string }> {
    if (!convId || !isValidSwarmConversationId(convId)) {
      return { summary: null, key: '-' }
    }
    const trPath = resolveBrainSubpath(
      brainDir,
      convId,
      '.system_generated',
      'logs',
      'transcript.jsonl'
    )
    if (!trPath) {
      return { summary: null, key: '-' }
    }
    const statStartedAt = Date.now()
    const opened = await openContainedFileInBrain(brainDir, trPath)
    if (!opened.ok) {
      if (opened.error !== 'error') {
        this.entries.delete(trPath)
      }
      return { summary: null, key: '-' }
    }
    try {
      const st = opened.stat
      const msgDir = resolveBrainSubpath(brainDir, convId, '.system_generated', 'messages')
      const stops = msgDir ? await readUndeliveredStopNotices(brainDir, msgDir) : []
      const stopsKey = stops
        .map((s) => (s.all ? '*' : s.taskId))
        .sort()
        .join(',')

      const hit = this.entries.get(trPath)
      if (
        hit &&
        hit.ino === st.ino &&
        hit.dev === st.dev &&
        hit.stopsKey === stopsKey &&
        isStatCleanUnchanged(st, hit.stat)
      ) {
        this.entries.delete(trPath)
        this.entries.set(trPath, hit)
        return { summary: hit.summary, key: hit.key }
      }

      const trRead = await readBoundedTranscriptLinesFromHandle(opened.handle, st)
      if (!trRead) {
        this.entries.delete(trPath)
        return { summary: null, key: '-' }
      }
      const summary = summarizeSwarmTranscriptLines(
        trRead.lines,
        trRead.lines.length,
        trRead.mtimeMs,
        stops
      )
      // Hash full bounded transcript text so same-size/same-mtime edits anywhere in the tail invalidate.
      const fullContent = `${trRead.lines.join('\n')}\0${stopsKey}`
      const check = classifyReadAgainstCache(
        { mtimeMs: st.mtimeMs, size: st.size },
        hit && hit.ino === st.ino && hit.dev === st.dev ? hit.stat : undefined,
        fullContent,
        statStartedAt
      )
      const nextStat = check.stat ?? hit?.stat ?? { mtimeMs: st.mtimeMs, size: st.size }
      // Derive the ETag key from stable file + summary fields so racy-window expiry causes no churn.
      const summaryHash = createHash('sha256')
        .update(
          JSON.stringify([
            summary.steps,
            summary.activity,
            summary.activityKind,
            summary.idle,
            summary.background,
            summary.replied,
            summary.replyAsk,
            summary.approvalPending,
            summary.approvalDetail,
            summary.last,
            summary.bgCommands
          ])
        )
        .digest('hex')
        .slice(0, 16)
      const key = `${st.mtimeMs}:${st.size}:${st.ino}:${summaryHash}`
      this.entries.delete(trPath)
      this.entries.set(trPath, {
        ino: st.ino,
        dev: st.dev,
        stat: nextStat,
        stopsKey,
        summary,
        key
      })
      if (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value
        if (oldest !== undefined) {
          this.entries.delete(oldest)
        }
      }
      return { summary, key }
    } catch {
      return { summary: null, key: '-' }
    } finally {
      await opened.handle.close().catch(() => {})
    }
  }
}
