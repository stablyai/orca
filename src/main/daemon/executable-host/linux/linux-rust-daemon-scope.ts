import { constants as fsConstants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { removeChromiumDisabledSessionBus } from '../../../pty/shell-startup/chromium-session-bus-env'
import { daemonScopeUnitName } from '../../process-scopes/daemon-cgroup-scope'

const SYSTEMD_RUN_BINARY = '/usr/bin/systemd-run'

export type LinuxDurableScopeCommand = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

/** Async systemd-run user scope command for `orca-terminal-host` so parent unit shutdown never kills live PTYs. */
export async function resolveLinuxRustDaemonScopeCommand(
  binPath: string,
  args: string[],
  launchNonce: string,
  env: NodeJS.ProcessEnv
): Promise<LinuxDurableScopeCommand | null> {
  if (process.platform !== 'linux') {
    return null
  }
  try {
    await access('/run/systemd/system')
    await access(SYSTEMD_RUN_BINARY, fsConstants.X_OK)
    const uid = process.getuid?.()
    const runtimeDir = env.XDG_RUNTIME_DIR || (uid !== undefined ? `/run/user/${uid}` : '')
    if (!runtimeDir || !(await stat(runtimeDir)).isDirectory()) {
      return null
    }
    const scopeEnv: NodeJS.ProcessEnv = { ...env, XDG_RUNTIME_DIR: runtimeDir }
    removeChromiumDisabledSessionBus(scopeEnv)
    return {
      command: SYSTEMD_RUN_BINARY,
      args: [
        '--user',
        '--scope',
        `--unit=${daemonScopeUnitName(launchNonce)}`,
        '--property=TimeoutStopSec=5s',
        '--collect',
        '--quiet',
        '--',
        binPath,
        ...args,
        '--fresh-daemon-scope'
      ],
      env: scopeEnv
    }
  } catch {
    return null
  }
}
