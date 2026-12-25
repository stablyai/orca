import { basename, dirname, join, posix, win32 } from 'node:path'

// Why a strict id: it becomes a file name, so it must never reach outside the session folder.
const AGENT_ID = /^[\w-]{1,64}$/

/** Where Claude writes a helper agent's own transcript: `<session>/subagents/agent-<id>.jsonl`, beside
 *  the session's. A helper's tool calls are recorded only there. Null for an id that is not a plain name. */
export function claudeSubagentTranscriptPath(
  sessionTranscriptPath: string,
  agentId: string
): string | null {
  return AGENT_ID.test(agentId)
    ? join(
        dirname(sessionTranscriptPath),
        basename(sessionTranscriptPath, '.jsonl'),
        'subagents',
        `agent-${agentId}.jsonl`
      )
    : null
}

/** Where Claude notes what that agent was launched to do, once its SubagentStart hook returns. */
export function claudeSubagentMetadataPath(
  sessionTranscriptPath: string,
  agentId: string
): string | null {
  const transcriptPath = claudeSubagentTranscriptPath(sessionTranscriptPath, agentId)
  return transcriptPath && transcriptPath.replace(/\.jsonl$/, '.meta.json')
}

export function isLocalClaudeTranscriptPath(path: string): boolean {
  return process.platform === 'win32'
    ? win32.isAbsolute(path) && !/^[\\/]/.test(path)
    : posix.isAbsolute(path)
}
