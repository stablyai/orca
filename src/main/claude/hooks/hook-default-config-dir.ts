import { homedir } from 'node:os'
import { join } from 'node:path'
import { readUserClaudeConfigDirAsSet } from '../../claude-accounts/profiles/claude-profile-paths'
import { resolveHomeDirOverride } from '../../filesystem/home-path-expansion'

export type ClaudeCompatibleHookSettings = {
  configDirName:
    | '.claude'
    | '.openclaude'
    | '.qoder'
    | '.qoder-cn'
    | '.qwen'
    | '.codebuddy'
    | '.codebuddy-cn'
  scriptBaseName:
    | 'claude-hook'
    | 'openclaude-hook'
    | 'qoder-hook'
    | 'qoder-cn-hook'
    | 'qwen-code-hook'
    | 'codebuddy-hook'
    | 'codebuddy-cn-hook'
  usesWindowsCompatLauncher: boolean
  windowsHookShell?: 'powershell'
  /** For agents whose CLI relocates its global settings away from ~/<configDirName>. */
  defaultConfigDir?: () => string
}

export function hookDefaultConfigDir(settings: ClaudeCompatibleHookSettings): string {
  if (settings.defaultConfigDir) {
    return settings.defaultConfigDir()
  }
  const homeDir = homedir()
  const fallback = join(homeDir, settings.configDirName)
  if (settings.configDirName !== '.claude') {
    return fallback
  }
  return resolveHomeDirOverride(readUserClaudeConfigDirAsSet(process.env), homeDir) ?? fallback
}
