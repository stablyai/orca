import os from 'node:os'
import path from 'node:path'

export const SERVICE_LABEL = 'com.quibo.engine'

export type ServicePaths = {
  envFile: string
  stateFile: string
  logFile: string
  agentsDir: string
  plistFile: string
}

export function servicePaths(
  home: string = os.homedir(),
  label: string = SERVICE_LABEL
): ServicePaths {
  const dataDir = path.join(home, 'Library', 'Application Support', 'Quibo Engine')
  const agentsDir = path.join(home, 'Library', 'LaunchAgents')
  return {
    envFile: path.join(dataDir, 'engine.env'),
    stateFile: path.join(dataDir, 'state.json'),
    logFile: path.join(home, 'Library', 'Logs', 'Quibo Engine', 'engine.log'),
    agentsDir,
    plistFile: path.join(agentsDir, `${label}.plist`)
  }
}

/** State lives beside the env file, so a service pointed at another env file is self-contained. */
export function stateFileFor(envFile: string): string {
  return path.join(path.dirname(envFile), 'state.json')
}
