import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isolateFromUserAgentBrowserSettings } from '../../../browser/agent-browser/helper-process/agent-browser-user-settings-isolation'
import type { TilionLaunch } from '../tilion-launch'

type LocalChromiumLaunch = {
  provider: 'electron' | 'chromium'
  executablePath: string
  browserArgs?: readonly string[]
}
export type ExternalChromiumLaunch = LocalChromiumLaunch | TilionLaunch

export function agentBrowserLaunchArgs(
  launch: ExternalChromiumLaunch,
  session: string,
  profilePath: string
): string[] {
  const args = ['--session', session]
  if (launch.provider === 'tilion') {
    if (launch.environment.ORCA_TILION_HEADED === '1') {
      args.push('--headed')
    }
    return [...args, '--provider', 'tilion']
  }
  args.push('--profile', profilePath, '--headed', 'false')
  if (launch.browserArgs?.length) {
    args.push('--args', launch.browserArgs.join('\n'))
  }
  return args
}

export async function writeAgentBrowserConfig(
  launch: ExternalChromiumLaunch,
  statePath: string
): Promise<string> {
  const name =
    launch.provider === 'tilion' ? 'agent-browser-tilion.json' : 'agent-browser-config.json'
  const path = join(statePath, name)
  await mkdir(statePath, { recursive: true, mode: 0o700 })
  await writeFile(path, agentBrowserConfig(launch), { mode: 0o600 })
  return path
}

function agentBrowserConfig(launch: ExternalChromiumLaunch): string {
  if (launch.provider !== 'tilion') {
    return '{}\n'
  }
  const plugin = {
    name: 'tilion',
    command: 'node',
    args: [launch.pluginPath],
    capabilities: ['browser.provider']
  }
  return `${JSON.stringify({ plugins: [plugin] })}\n`
}

// Both pick the socket directory, so dropping either loses a running helper and its live tabs.
const SOCKET_LOCATION_KEYS = ['AGENT_BROWSER_SOCKET_DIR', 'AGENT_BROWSER_NAMESPACE']

// No idle timeout: this daemon owns the user’s remote Chromium and all its live tabs.
// agent-browser 0.33+ reads an unset timeout as one hour, so only "0" keeps it unbounded.
export function externalChromiumAgentBrowserEnvironment(options: {
  launch: ExternalChromiumLaunch
  profilePath: string
  sessionName: string
  configPath: string
}): NodeJS.ProcessEnv {
  const { launch } = options
  const inherited = launch.provider === 'tilion' ? launch.environment : process.env
  const env = {
    ...isolateFromUserAgentBrowserSettings(inherited, SOCKET_LOCATION_KEYS),
    AGENT_BROWSER_SESSION: options.sessionName,
    // An explicit config skips ~/.agent-browser/config.json and ./agent-browser.json.
    AGENT_BROWSER_CONFIG: options.configPath
  }
  if (launch.provider === 'tilion') {
    return env
  }
  return {
    ...env,
    AGENT_BROWSER_IDLE_TIMEOUT_MS: inherited.AGENT_BROWSER_IDLE_TIMEOUT_MS?.trim() || '0',
    AGENT_BROWSER_EXECUTABLE_PATH: launch.executablePath,
    AGENT_BROWSER_PROFILE: options.profilePath,
    AGENT_BROWSER_ARGS: launch.browserArgs?.join('\n') ?? ''
  }
}
