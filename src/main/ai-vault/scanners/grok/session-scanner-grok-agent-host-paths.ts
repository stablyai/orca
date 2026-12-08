import { basename, dirname, join } from 'node:path'
import { isSafeGrokSessionId } from '../../../../shared/agent-hook-listener/providers/grok/grok-session-paths'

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
    basename(transcriptsDir) !== 'agent-transcripts' ||
    basename(projectsDir) !== 'projects' ||
    !['agent-host', 'agent-host-daemon'].includes(basename(hostRoot))
  ) {
    return undefined
  }
  return join(hostRoot, 'sessions', sessionId, 'meta.json')
}
