import { isolateFromUserAgentBrowserSettings } from '../../../browser/agent-browser/helper-process/agent-browser-user-settings-isolation'
import type { ExternalChromiumLaunch } from './external-chromium-browser-session'

// Both pick the socket directory, so dropping either loses a running helper and its live tabs.
const SOCKET_LOCATION_KEYS = ['AGENT_BROWSER_SOCKET_DIR', 'AGENT_BROWSER_NAMESPACE']

export function parseChromiumCdpEndpoint(value: string): URL | null {
  const endpoint = URL.parse(value)
  return endpoint &&
    ['http:', 'https:', 'ws:', 'wss:'].includes(endpoint.protocol) &&
    !endpoint.username &&
    !endpoint.password &&
    !endpoint.hash
    ? endpoint
    : null
}

// No idle timeout: this daemon owns the user’s remote Chromium and all its live tabs.
// agent-browser 0.33+ reads an unset timeout as one hour, so only "0" keeps it unbounded.
export function externalChromiumAgentBrowserEnvironment(options: {
  inheritedEnv: NodeJS.ProcessEnv
  launch: ExternalChromiumLaunch
  profilePath: string
  sessionName: string
  configPath: string
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...isolateFromUserAgentBrowserSettings(options.inheritedEnv, SOCKET_LOCATION_KEYS),
    AGENT_BROWSER_IDLE_TIMEOUT_MS:
      options.inheritedEnv.AGENT_BROWSER_IDLE_TIMEOUT_MS?.trim() || '0',
    AGENT_BROWSER_NO_VERSION_CHECK: '1',
    AGENT_BROWSER_SESSION: options.sessionName,
    // An explicit config skips ~/.agent-browser/config.json and ./agent-browser.json.
    AGENT_BROWSER_CONFIG: options.configPath
  }
  delete env.ORCA_BROWSER_CDP_URL
  return 'cdpEndpoint' in options.launch
    ? { ...env, AGENT_BROWSER_CDP: options.launch.cdpEndpoint, AGENT_BROWSER_PIN_TAB: '1' }
    : {
        ...env,
        AGENT_BROWSER_EXECUTABLE_PATH: options.launch.executablePath,
        AGENT_BROWSER_PROFILE: options.profilePath,
        AGENT_BROWSER_ARGS: options.launch.browserArgs?.join('\n') ?? ''
      }
}
