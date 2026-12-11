import { join } from 'node:path'
import { cursorWorkspaceSlug } from '../../../agent-launch/cursor-workspace-slug'
import { GrokSessionPathLookupQueue } from './grok-session-path-lookup-queue'
import {
  findInGrokGroupDirs,
  GROK_SESSION_GROUP_SCAN_MAX_ENTRIES,
  isRealGrokSessionFile,
  isRealGrokSessionFileSync,
  isSafeGrokSessionId
} from './grok-session-paths'

export const GROK_AGENT_TRANSCRIPTS_DIR = 'agent-transcripts'

/** Grok 2.0 writes `<grokHome>/agent-host/projects/<slug>/agent-transcripts/<id>/<id>.jsonl`. */
export function grokAgentHostProjectsDir(grokHome: string): string {
  return join(grokHome, 'agent-host', 'projects')
}

/** Resolve only the exact cwd-slug candidate; safe for synchronous hook hot paths. */
export function resolveGrokAgentHostTranscriptPathSync(args: {
  sessionId: string
  cwd?: string | null
  projectsDir: string
}): string | null {
  const sessionId = args.sessionId.trim()
  if (!isSafeGrokSessionId(sessionId)) {
    return null
  }
  const cwd = args.cwd?.trim()
  if (!cwd) {
    return null
  }
  const slug = cursorWorkspaceSlug(cwd)
  if (!slug) {
    return null
  }
  const candidate = join(
    args.projectsDir,
    slug,
    GROK_AGENT_TRANSCRIPTS_DIR,
    sessionId,
    `${sessionId}.jsonl`
  )
  return isRealGrokSessionFileSync(args.projectsDir, candidate) ? candidate : null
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
