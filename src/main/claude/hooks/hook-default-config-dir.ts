import { homedir } from 'node:os'
import { join } from 'node:path'
import { defaultClaudeConfigDir } from '../structured/launch/claude-config-dir-pin'

export function hookDefaultConfigDir(configDirName: string): string {
  return configDirName === '.claude' ? defaultClaudeConfigDir() : join(homedir(), configDirName)
}
