import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../../shared/file-access/absolute-dir-override'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { expandLeadingHomePath } from '../../filesystem/home-path-expansion'

export function hookDefaultConfigDir(configDirName: string): string {
  const homeDir = homedir()
  const fallback = join(homeDir, configDirName)
  if (configDirName !== '.claude') {
    return fallback
  }
  const trimmed = readUserClaudeConfigDirAsSet(process.env)?.trim()
  return trimmed
    ? resolveAbsoluteDirOverride(expandLeadingHomePath(trimmed, homeDir), fallback)
    : fallback
}
