import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  isDshSessionLogPath,
  selectDshCanonicalGenerationFiles
} from '../../../../shared/dsh-session-log'
import { getDshHome } from '../../../dsh/hook-settings'
import type { AiVaultAgentSource } from '../../discovery/session-scanner-agent-sources'

function dshSessionRootDirs(
  overrideDir: string | undefined,
  wslHomeDirs: readonly string[]
): string[] {
  const localRoot = overrideDir ?? join(getDshHome(), 'sessions')
  const defaultHomeRoot = join(homedir(), '.dsh', 'sessions')
  const roots = [localRoot]
  if (!overrideDir && defaultHomeRoot !== localRoot) {
    roots.push(defaultHomeRoot)
  }
  for (const wslHome of wslHomeDirs) {
    roots.push(join(wslHome, '.dsh', 'sessions'))
  }
  return roots
}

/** Scans `$DSH_HOME/sessions/<cwd-slug>/<session-id>/session(.vN)?.jsonl(.zstd)?`, selecting the highest canonical generation per session. */
export const DSH_AGENT_SOURCE: AiVaultAgentSource = {
  rootDirs: (options, wslHomeDirs) => dshSessionRootDirs(options.dshSessionsDir, wslHomeDirs),
  extensions: ['.jsonl', '.zstd'],
  filePredicate: isDshSessionLogPath,
  selectFiles: selectDshCanonicalGenerationFiles,
  dedupeRealRootDirs: true
}
