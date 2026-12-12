import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AiVaultAgentSource } from '../ai-vault/discovery/session-scanner-agent-sources'
import { isVibeLegacyMetaPath, vibeLegacyFolderPrefix } from './vibe-legacy-session'
import { vibeLegacyStoreRevision } from './vibe-legacy-duplicates'
import { vibeStoreRevision } from './vibe-store-revision'

export const VIBE_HISTORY_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomes) => {
    const saveDir = join(process.env.VIBE_HOME || join(homedir(), '.vibe'), 'logs', 'session')
    return [
      ...(options.mistralVibeSessionDirs ?? [join(saveDir, 'unified')]),
      ...wslHomes.map((home) => join(home, '.vibe', 'logs', 'session', 'unified')),
      // Earlier `session_*` folders sit one level up; `unified` there holds no meta.json.
      ...(options.mistralVibeLegacyPrefixes
        ? Object.keys(options.mistralVibeLegacyPrefixes)
        : [saveDir]),
      ...wslHomes.map((home) => join(home, '.vibe', 'logs', 'session'))
    ]
  },
  extensions: ['', '.json'],
  filePredicate: (path, options) => {
    if (basename(path) !== 'meta.json') {
      return basename(path) === 'CURRENT'
    }
    const directory = dirname(path)
    const prefix = vibeLegacyFolderPrefix(directory)
    return (
      prefix !== undefined &&
      (options?.mistralVibeLegacyPrefixes?.[dirname(directory)] ?? ['session']).includes(prefix)
    )
  },
  contentRevision: (path, signal) =>
    isVibeLegacyMetaPath(path)
      ? vibeLegacyStoreRevision(path, signal)
      : vibeStoreRevision(dirname(path), signal),
  directoryPredicate: (_name, depth) => depth === 0,
  dedupeRealRootDirs: true
}
