import { basename, dirname, join } from 'node:path'
import { GROK_AGENT_TRANSCRIPTS_DIR } from '../../../../shared/agent-hook-listener/providers/grok/grok-agent-host-paths'
import { isSafeGrokSessionId } from '../../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { pathSegments } from '../../discovery/session-file-discovery'

const GROK_AGENT_HOST_DIRS = ['agent-host', 'agent-host-daemon']

/** A legacy summary.json here would make the whole-directory delete remove agent-transcripts/. */
export function isInsideGrokAgentHostStore(filePath: string): boolean {
  const segments = pathSegments(filePath)
  return segments.some(
    (segment, index) =>
      GROK_AGENT_HOST_DIRS.includes(segment.toLowerCase()) &&
      segments[index + 1]?.toLowerCase() === 'projects'
  )
}

/** Both agent-host stores place a transcript below projects/<slug>/agent-transcripts/<id>/. */
export function grokAgentHostMetadataPath(transcriptPath: string): string | undefined {
  if (!transcriptPath.endsWith('.jsonl')) {
    return undefined
  }
  const sessionId = basename(transcriptPath, '.jsonl')
  const sessionDir = dirname(transcriptPath)
  const transcriptsDir = dirname(sessionDir)
  const projectsDir = dirname(dirname(transcriptsDir))
  const hostRoot = dirname(projectsDir)
  if (
    !isSafeGrokSessionId(sessionId) ||
    basename(sessionDir) !== sessionId ||
    basename(transcriptsDir) !== GROK_AGENT_TRANSCRIPTS_DIR ||
    basename(projectsDir) !== 'projects' ||
    !GROK_AGENT_HOST_DIRS.includes(basename(hostRoot))
  ) {
    return undefined
  }
  return join(hostRoot, 'sessions', sessionId, 'meta.json')
}
