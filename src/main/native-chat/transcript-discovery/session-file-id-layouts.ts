import { win32 } from 'node:path'
import { GROK_CHAT_HISTORY_FILE } from '../../../shared/agent-hook-listener/providers/grok/grok-session-paths'
import { GROK_AGENT_TRANSCRIPTS_DIR } from '../../../shared/agent-hook-listener/providers/grok/grok-agent-host-paths'
import { isClaudeProjectBucketDirectory } from '../../ai-vault/scanners/claude/claude-project-dir-encoding'
import { isOmpConversationDirectory } from '../../ai-vault/scanners/omp/session-scanner-omp-subagent-transcripts'

export type SessionIdLookupAgent =
  | 'claude'
  | 'codex'
  | 'copilot'
  | 'grok'
  | 'grok-agent-host'
  | 'muse'
  | 'omp'

export type SessionFileIdLayout = {
  fileMatchesId: (path: string, sessionId: string) => boolean
  /** depth 0 is a direct root child; false prunes this directory. */
  directoryPredicate?: (name: string, depth: number, wanted: (id: string) => boolean) => boolean
}

// win32 parsing handles both native and WSL UNC separators.
function stem(path: string): string {
  return win32.basename(path, win32.extname(path))
}

export const SESSION_FILE_ID_LAYOUTS: Record<SessionIdLookupAgent, SessionFileIdLayout> = {
  claude: {
    fileMatchesId: (path, id) => win32.basename(path) === `${id}.jsonl`,
    directoryPredicate: isClaudeProjectBucketDirectory
  },
  codex: {
    fileMatchesId: (path, id) => {
      const name = stem(path)
      return name === id || name.endsWith(`-${id}`)
    }
  },
  copilot: {
    fileMatchesId: (path, id) =>
      win32.basename(path) === 'events.jsonl' && win32.basename(win32.dirname(path)) === id,
    directoryPredicate: (name, depth, wanted) => depth === 0 && wanted(name)
  },
  grok: {
    fileMatchesId: (path, id) =>
      win32.basename(path) === GROK_CHAT_HISTORY_FILE && win32.basename(win32.dirname(path)) === id,
    directoryPredicate: (name, depth, wanted) => depth === 0 || (depth === 1 && wanted(name))
  },
  'grok-agent-host': {
    fileMatchesId: (path, id) =>
      win32.basename(path) === `${id}.jsonl` &&
      win32.basename(win32.dirname(path)) === id &&
      win32.basename(win32.dirname(win32.dirname(path))) === GROK_AGENT_TRANSCRIPTS_DIR,
    directoryPredicate: (name, depth, wanted) =>
      depth === 0 ||
      (depth === 1 && name === GROK_AGENT_TRANSCRIPTS_DIR) ||
      (depth === 2 && wanted(name))
  },
  // <root>/YYYY/MM/DD/<id>/session.jsonl; deeper subagent logs are pruned.
  muse: {
    fileMatchesId: (path, id) =>
      win32.basename(path) === 'session.jsonl' && win32.basename(win32.dirname(path)) === id,
    directoryPredicate: (name, depth, wanted) => depth < 3 || (depth === 3 && wanted(name))
  },
  omp: {
    fileMatchesId: (path, id) => {
      const name = stem(path)
      return name === id || name.endsWith(`_${id}`)
    },
    // Prune subagent artifact directories: their suffix can match the parent ID and steal its transcript.
    directoryPredicate: isOmpConversationDirectory
  }
}
