import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../../../shared/file-access/absolute-dir-override'
import { isVibeUnifiedSessionPath } from '../../../../shared/ai-vault/session-display/vibe-unified-session-path'
import { sessionRootDirs } from '../../discovery/session-scanner-roots'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'

// Vibe stores sessions in $VIBE_HOME/logs/session: session_<ts>_<id>/{messages.jsonl,meta.json} in older
// releases, unified/<id>/{meta.json,CURRENT,...} since.
const VIBE_SESSIONS_DIR = join(
  resolveAbsoluteDirOverride(process.env.VIBE_HOME, join(homedir(), '.vibe')),
  'logs',
  'session'
)

/** Scans Vibe's older `session_<ts>_<id>/messages.jsonl` sessions and its unified session store. */
export const VIBE_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) =>
    sessionRootDirs(options.mistralVibeSessionsDir ?? VIBE_SESSIONS_DIR, wslHomeDirs, [
      '.vibe',
      'logs',
      'session'
    ]),
  extensions: ['.jsonl', '.json'],
  // Skip the active/ locks and plugins/ beside the sessions, and unified/'s subagent folders.
  directoryPredicate: (name, depth) =>
    depth === 0
      ? name.startsWith('session_') || name === 'unified'
      : depth === 1 && !name.startsWith('child-'),
  filePredicate: (filePath) =>
    isVibeUnifiedSessionPath(filePath) ||
    (basename(filePath) === 'messages.jsonl' && basename(dirname(filePath)).startsWith('session_')),
  // An older session's meta.json carries its id, title and stats; CURRENT moves with each
  // generation a unified session saves.
  contentDependencyPath: (filePath) =>
    join(dirname(filePath), isVibeUnifiedSessionPath(filePath) ? 'CURRENT' : 'meta.json')
}
