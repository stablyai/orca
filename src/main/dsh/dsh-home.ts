import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '#shared/file-access/absolute-dir-override'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'

export function getDshHome(): string {
  return resolveAbsoluteDirOverride(
    readEnvironmentVariable(process.env, 'DSH_HOME'),
    join(homedir(), '.dsh')
  )
}
