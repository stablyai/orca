import { join } from 'node:path'
import { GrokSessionPathLookupQueue } from './grok-session-path-lookup-queue'
import {
  findInGrokGroupDirs,
  GROK_SESSION_GROUP_SCAN_MAX_ENTRIES,
  isRealGrokSessionFile,
  isSafeGrokSessionId
} from './grok-session-paths'

export const GROK_AGENT_TRANSCRIPTS_DIR = 'agent-transcripts'

/** Grok 2.0 writes `<grokHome>/agent-host/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`. */
export function grokAgentHostProjectsDir(grokHome: string): string {
  return join(grokHome, 'agent-host', 'projects')
}

const lookupQueue = new GrokSessionPathLookupQueue((projectsDir, sessionId, maxGroupEntries) =>
  // The bounded scan already skips symlinked project buckets.
  findInGrokGroupDirs(projectsDir, maxGroupEntries, async (projectDir) => {
    const transcript = join(projectDir, GROK_AGENT_TRANSCRIPTS_DIR, sessionId, `${sessionId}.jsonl`)
    return (await isRealGrokSessionFile(projectsDir, transcript)) ? transcript : null
  })
)

export function getCachedGrokAgentHostTranscriptBySessionId(
  projectsDir: string,
  sessionId: string
): string | null {
  const trimmedId = sessionId.trim()
  return isSafeGrokSessionId(trimmedId) ? lookupQueue.getCached(projectsDir, trimmedId) : null
}

/** Async bounded lookup with inflight dedupe and a small successful-result cache, like Grok 1.x. */
export function findGrokAgentHostTranscriptBySessionId(
  projectsDir: string,
  sessionId: string
): Promise<string | null> {
  const trimmedId = sessionId.trim()
  if (!isSafeGrokSessionId(trimmedId)) {
    return Promise.resolve(null)
  }
  return lookupQueue.find(projectsDir, trimmedId, GROK_SESSION_GROUP_SCAN_MAX_ENTRIES)
}
