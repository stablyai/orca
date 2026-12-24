import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'

/** Scans `$FREEHAND_HOME/sessions/<id>/session.json` and tracks all consumed session sidecars. */
export const FREEHAND_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) => {
    const primary =
      options.freehandSessionsDir ??
      join(process.env.FREEHAND_HOME?.trim() || join(homedir(), '.freehand'), 'sessions')
    return [primary, ...wslHomeDirs.map((wslHome) => join(wslHome, '.freehand', 'sessions'))]
  },
  extensions: ['.json'],
  directoryPredicate: (name, depth) => depth === 0 && !name.startsWith('.'),
  filePredicate: (filePath) => basename(filePath) === 'session.json',
  contentDependencyPath: (filePath) => {
    const sessionDir = dirname(filePath)
    return [
      join(sessionDir, 'log', 'journal.jsonl'),
      join(sessionDir, 'transcript.json'),
      join(sessionDir, 'messages.json'),
      join(sessionDir, 'config.json'),
      join(sessionDir, '.state', 'meta.json')
    ]
  }
}
