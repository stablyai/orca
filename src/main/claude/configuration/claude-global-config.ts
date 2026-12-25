import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { resolveClaudeGlobalConfigFileAsync } from './claude-folder-trust-file-async'
import { readEnvironmentVariable } from '../../../shared/shell/launch/environment-overlay'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { isPlainRecord } from '../../../shared/validation/plain-record'

/** The global config a local Claude child launched with this env reads; null when missing or unreadable. */
export async function readClaudeGlobalConfig(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform
): Promise<Record<string, unknown> | null> {
  const style = platform === 'win32' ? 'win32' : 'posix'
  const configFile = await resolveClaudeGlobalConfigFileAsync({
    env,
    homeDir:
      readEnvironmentVariable(env, style === 'win32' ? 'USERPROFILE' : 'HOME', platform) ||
      homedir(),
    style
  })
  try {
    const parsed: unknown = parseJsonWithoutByteOrderMark(await readFile(configFile, 'utf8'))
    return isPlainRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}
