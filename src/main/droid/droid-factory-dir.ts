import { homedir } from 'node:os'
import { join } from 'node:path'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'

/** The home Droid keeps `.factory` under: FACTORY_HOME_OVERRIDE when absolute, else the user home. */
export function droidHomeDir(): string {
  return resolveAbsoluteDirOverride(process.env.FACTORY_HOME_OVERRIDE, homedir())
}

export function droidFactoryDir(): string {
  return join(droidHomeDir(), '.factory')
}
