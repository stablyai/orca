import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'

export function getDshHome(): string {
  return resolveAbsoluteDirOverride(process.env.DSH_HOME, join(homedir(), '.dsh'))
}
