import { readdir } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  canonicalCodexGoneRunThreadId,
  resolveLocalCodexRolloutFile
} from '../../codex/structured/threads/codex-gone-run-rollout'
import { readCodexRolloutSessionMetaId } from '../../codex/history/rollouts/codex-rollout-session-meta'
import { readCodexGoneRunRolloutFromWorker } from '../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import { codexPhysicalRolloutId } from '../transcript-history/codex/codex-rollout-history-source'
import { forEachSessionFile } from '../../ai-vault/discovery/session-scanner-discovery'
import {
  COMPRESSED_ROLLOUT_SUFFIX,
  preferPlainRolloutTwin,
  rolloutTwinPath
} from '../../codex/history/rollouts/codex-rollout-compressed-twin'
import { findCopilotSessionTranscript } from '../../copilot/copilot-transcript-import'
import {
  findGrokChatHistoryByCwd,
  findGrokChatHistoryBySessionId
} from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { findGrokAgentHostTranscriptBySessionId } from '../../../shared/agent-hook-listener/providers/grok/grok-agent-host-paths'
import { findClaudeSessionFile } from './session-file-resolver-claude-probe'
import { SESSION_FILE_ID_LAYOUTS, type SessionIdLookupAgent } from './session-file-id-layouts'

export type HostSessionLookupOptions = {
  cwd?: string
  /** Claude only: probe just the cwd's own buckets, as given and resolved, never every bucket. */
  cwdBucketOnly?: boolean
  signal?: AbortSignal
  strictErrors?: boolean
  assertCurrent?: () => void
  includeCompressed?: boolean
  followCodexContinuation?: boolean
  onCodexStore?: (root: string) => void
  codexFileMatch?: (path: string) => boolean
}

export async function findHostSessionFile(
  agent: SessionIdLookupAgent,
  root: string,
  sessionId: string,
  options: HostSessionLookupOptions
): Promise<string | null> {
  const { signal, strictErrors, assertCurrent } = options
  if (agent === 'grok' && options.cwd) {
    const byCwd = await findGrokChatHistoryByCwd({ sessionId, cwd: options.cwd, sessionsDir: root })
    signal?.throwIfAborted()
    if (byCwd) {
      return byCwd
    }
  }
  if (agent === 'grok-agent-host' || (agent === 'grok' && !strictErrors)) {
    // Bound main-thread work with direct-layout async lookup rather than a recursive scan.
    signal?.throwIfAborted()
    const findBySessionId =
      agent === 'grok' ? findGrokChatHistoryBySessionId : findGrokAgentHostTranscriptBySessionId
    const history = await findBySessionId(root, sessionId)
    signal?.throwIfAborted()
    return history
  }
  if (agent === 'claude') {
    return findClaudeSessionFile(root, sessionId, options)
  }
  if (agent === 'copilot') {
    signal?.throwIfAborted()
    return findCopilotSessionTranscript(root, sessionId)
  }
  const { directoryPredicate, ...layout } = SESSION_FILE_ID_LAYOUTS[agent]
  const fileMatchesId = options.codexFileMatch ?? layout.fileMatchesId
  const wanted = (id: string): boolean => id === sessionId
  const compressed = agent === 'codex' && options.includeCompressed === true
  // An id names one file, so the walk stops at the first match through its own abort reason.
  const found = new AbortController()
  let hit: string | null = null
  try {
    // The walk handles missing roots; synchronous existence probes would block the main thread.
    await forEachSessionFile(
      root,
      agent,
      [],
      {
        extensions: new Set(compressed ? ['.jsonl', COMPRESSED_ROLLOUT_SUFFIX] : ['.jsonl']),
        filePredicate: (path) =>
          path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
            ? path.endsWith(`.jsonl${COMPRESSED_ROLLOUT_SUFFIX}`) &&
              fileMatchesId(rolloutTwinPath(path), sessionId)
            : fileMatchesId(path, sessionId),
        directoryPredicate: directoryPredicate
          ? (name, depth) => directoryPredicate(name, depth, wanted)
          : undefined,
        signal: signal ? AbortSignal.any([signal, found.signal]) : found.signal,
        readDirectory:
          assertCurrent &&
          (async (path) => {
            assertCurrent()
            const entries = await readdir(path, { withFileTypes: true })
            assertCurrent()
            return entries
          }),
        strictErrors
      },
      (path) => {
        hit ??= path
        found.abort()
      }
    )
  } catch (error) {
    if (hit === null || signal?.aborted) {
      throw error
    }
  }
  signal?.throwIfAborted()
  return hit && (compressed ? preferPlainRolloutTwin(hit) : hit)
}

// After pagination the original file still matches the thread id, but only the indexed segment receives turns.
export async function indexedCodexContinuation(
  root: string,
  sessionId: string,
  signal?: AbortSignal
) {
  signal?.throwIfAborted()
  const id = canonicalCodexGoneRunThreadId(sessionId)
  if (!id || basename(root) !== 'sessions') {
    return null
  }
  try {
    const result = await waitForPromiseWithSignal(
      readCodexGoneRunRolloutFromWorker(
        dirname(root),
        process.env.CODEX_SQLITE_HOME?.trim() || null,
        id,
        'discovery'
      ),
      signal
    )
    if (result.status !== 'found') {
      return null
    }
    const physicalId = codexPhysicalRolloutId(result.suffix)
    if (!physicalId || physicalId === id) {
      return null
    }
    const file = await resolveLocalCodexRolloutFile(dirname(root), result.suffix, signal)
    const metaId = await readCodexRolloutSessionMetaId(file, signal)
    if (metaId?.toLowerCase() !== id) {
      return null
    }
    return file
  } catch {
    signal?.throwIfAborted()
    return null
  }
}
