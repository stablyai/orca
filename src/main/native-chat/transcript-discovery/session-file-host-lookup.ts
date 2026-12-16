import { extname } from 'node:path'
import type { Dirent } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { readdir } from 'node:fs/promises'
import { openDirectory } from '../../../shared/open-directory'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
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
  signal?: AbortSignal
  strictErrors?: boolean
  assertCurrent?: () => void
  includeCompressed?: boolean
  streamDirectory?: boolean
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
  const { fileMatchesId, directoryPredicate } = SESSION_FILE_ID_LAYOUTS[agent]
  const wanted = (id: string): boolean => id === sessionId
  const compressed = agent === 'codex' && options.includeCompressed === true
  const extensions = new Set(compressed ? ['.jsonl', COMPRESSED_ROLLOUT_SUFFIX] : ['.jsonl'])
  // An id names one file, so the walk stops at the first match through its own abort reason.
  const found = new AbortController()
  let hit: string | null = null
  let visited = 0
  const matches = (path: string) =>
    path.endsWith(COMPRESSED_ROLLOUT_SUFFIX)
      ? compressed &&
        path.endsWith(`.jsonl${COMPRESSED_ROLLOUT_SUFFIX}`) &&
        fileMatchesId(rolloutTwinPath(path), sessionId)
      : fileMatchesId(path, sessionId)
  try {
    // The walk handles missing roots; synchronous existence probes would block the main thread.
    await forEachSessionFile(
      root,
      agent,
      [],
      {
        extensions,
        filePredicate: matches,
        directoryPredicate: directoryPredicate
          ? (name, depth) => directoryPredicate(name, depth, wanted)
          : undefined,
        signal: signal ? AbortSignal.any([signal, found.signal]) : found.signal,
        readDirectory:
          assertCurrent || options.streamDirectory
            ? async (path) => {
                assertCurrent?.()
                if (options.streamDirectory) {
                  const entries: Dirent[] = []
                  for await (const entry of await openDirectory(path)) {
                    signal?.throwIfAborted()
                    if (++visited % 4096 === 0) {
                      await setImmediate(undefined, { signal })
                      assertCurrent?.()
                    }
                    if (entry.isDirectory()) {
                      entries.push(entry)
                    } else if (
                      entry.isFile() &&
                      extensions.has(extname(entry.name).toLowerCase()) &&
                      matches(entry.name)
                    ) {
                      return [entry]
                    }
                  }
                  assertCurrent?.()
                  return entries
                }
                const pending = readdir(path, { withFileTypes: true })
                const entries = signal
                  ? await waitForPromiseWithSignal(pending, signal)
                  : await pending
                assertCurrent?.()
                return entries
              }
            : undefined,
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
