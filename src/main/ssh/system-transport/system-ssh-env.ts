import { createWindowsAppPathSnapshot } from '../../pty/environment/windows-app-path'
import { mergePersistedWindowsPath } from '../../pty/environment/windows-environment-path'

/** Per-child env with persisted Windows machine/user PATH merged so bare ProxyCommand executables resolve. */
export function createSystemSshEnv(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = createWindowsAppPathSnapshot(process.env)
  mergePersistedWindowsPath(env)
  return overrides ? { ...env, ...overrides } : env
}
