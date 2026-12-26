import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import type { AiVaultScanOptions } from '../../session-scanner-types'
import type { AiVaultAgentSource } from '../../discovery/ai-vault-agent-source'
import {
  isVibeLegacyMetaPath,
  vibeLegacyFolderPrefix
} from '../../../native-chat/transcript-history/mistral-vibe/vibe-legacy-session'
import { vibeLegacyStoreRevision } from '../../../native-chat/transcript-history/mistral-vibe/vibe-legacy-duplicates'
import { vibeStoreRevision } from '../../../native-chat/transcript-history/mistral-vibe/vibe-store-revision'

function isLegacySessionFolder(name: string, saveDir: string, options?: AiVaultScanOptions) {
  const prefix = vibeLegacyFolderPrefix(name)
  return (
    prefix !== undefined &&
    (options?.mistralVibeLegacyPrefixes?.[saveDir] ?? ['session']).includes(prefix)
  )
}

function isUnifiedRoot(dir: string, options?: AiVaultScanOptions) {
  return (
    options?.mistralVibeSessionDirs?.includes(dir) ||
    (basename(dir) === 'unified' && !options?.mistralVibeLegacyPrefixes?.[dir])
  )
}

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
  filePredicate: (path, _rootDir, options) => {
    if (basename(path) !== 'meta.json') {
      return basename(path) === 'CURRENT'
    }
    const directory = dirname(path)
    return isLegacySessionFolder(basename(directory), dirname(directory), options)
  },
  contentRevision: (path, signal) =>
    isVibeLegacyMetaPath(path)
      ? vibeLegacyStoreRevision(path, signal)
      : vibeStoreRevision(dirname(path), signal),
  directoryPredicate: (name, depth, parent, options) =>
    depth === 0 &&
    // A wide save_dir (a home folder, a workspace) holds folders that are not Vibe's to list.
    (isUnifiedRoot(parent, options) || isLegacySessionFolder(name, parent, options)),
  dedupeRealRootDirs: true
}
