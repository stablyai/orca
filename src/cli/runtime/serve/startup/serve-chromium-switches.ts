import { getPresentStringFlag } from '../../../arguments/flags'

const isLinux = process.platform === 'linux'

// Elsewhere the default server is Electron, which would take what the note below calls ignored.
export const SERVE_CHROMIUM_SWITCHES = isLinux
  ? [
      'no-sandbox',
      'disable-setuid-sandbox',
      'disable-gpu',
      'disable-dev-shm-usage',
      'no-proxy-server'
    ]
  : []
const PASSED_ON_VALUE_SWITCHES = [
  'proxy-server',
  'proxy-bypass-list',
  'proxy-pac-url',
  'ozone-platform',
  'disable-features'
]
export const SERVE_CHROMIUM_VALUE_SWITCHES = isLinux
  ? ['user-data-dir', ...PASSED_ON_VALUE_SWITCHES]
  : []

/** An empty value, from an unset variable in a script, counts as not set. */
function switchValue(flags: Map<string, string | boolean>, name: string): string | undefined {
  return flags.get(name) === '' ? undefined : getPresentStringFlag(flags, name)
}

export function readServeChromiumSwitches(flags: Map<string, string | boolean>): {
  userDataDir: string | undefined
  chromiumSwitches: string[]
} {
  return {
    userDataDir: switchValue(flags, 'user-data-dir'),
    chromiumSwitches: [
      ...SERVE_CHROMIUM_SWITCHES.filter((name) => flags.has(name)).map((name) => `--${name}`),
      ...PASSED_ON_VALUE_SWITCHES.flatMap((name) => {
        const value = switchValue(flags, name)
        return value === undefined ? [] : [`--${name}=${value}`]
      })
    ]
  }
}

/** Names only: a proxy address can hold a password. */
export function ignoredChromiumSwitchesNote(switches: readonly string[]): string {
  const names = switches.map((item) => item.split('=', 1)[0]).join(', ')
  const proxyHint = names.includes('proxy')
    ? ' For a proxy, set HTTPS_PROXY and HTTP_PROXY, and NO_PROXY=localhost,127.0.0.1.'
    : ''
  const sandboxHint = names.includes('sandbox')
    ? ' For browser panes as root or in a container, set ELECTRON_DISABLE_SANDBOX=1.'
    : ''
  return `[serve] Ignored unless Orca serves through Electron (ORCA_SERVE_RUNTIME=electron): ${names}.${proxyHint}${sandboxHint}\n`
}
