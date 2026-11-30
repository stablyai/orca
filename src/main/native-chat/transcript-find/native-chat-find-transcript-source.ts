import type { AgentType } from '../../../shared/agent-status/contracts/agent-status-types'
import { resolveSessionFilePath } from '../session-file-resolver'
import {
  readTranscriptFileVersion,
  type TranscriptFileVersion
} from '../transcript-watching/transcript-file-version'

const sources = new Map<string, { path: string; expires: number }>()
const SOURCE_IDLE_MS = 60_000

/** A Find query and each page of its jump share the same owning-host source. */
export async function resolveNativeChatFindTranscript(
  agent: AgentType,
  sessionId: string,
  transcriptPath?: string,
  signal?: AbortSignal
): Promise<{ path: string; version: TranscriptFileVersion } | null> {
  const key = JSON.stringify([agent, sessionId, transcriptPath])
  const kept = sources.get(key)
  if (kept && kept.expires > Date.now()) {
    try {
      const version = await readTranscriptFileVersion(kept.path, signal)
      kept.expires = Date.now() + SOURCE_IDLE_MS
      return { path: kept.path, version }
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
  }
  sources.delete(key)
  const path = await resolveSessionFilePath(agent, sessionId, { transcriptPath }, signal)
  if (!path) {
    return null
  }
  const version = await readTranscriptFileVersion(path, signal)
  sources.set(key, { path, expires: Date.now() + SOURCE_IDLE_MS })
  if (sources.size > 8) {
    sources.delete(sources.keys().next().value!)
  }
  return { path, version }
}
