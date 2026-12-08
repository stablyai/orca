import { runProcess, spawnProcess } from '@orca/process-host'

export type PortalColorScheme = 'dark' | 'light' | null

const PORTAL_ARGS = [
  '--session',
  '--dest',
  'org.freedesktop.portal.Desktop',
  '--object-path',
  '/org/freedesktop/portal/desktop'
]

// The portal reports 1 for prefer-dark, 2 for prefer-light and 0 for no preference. GNOME's
// light mode is 0, and the spec asks apps to use their default then, so only 1 is dark.
function decodeColorScheme(value: string): PortalColorScheme {
  return value === '1' ? 'dark' : value === '0' || value === '2' ? 'light' : null
}

/** Parses a `gdbus call` reply to Settings.ReadOne `(<uint32 1>,)` or the deprecated Read
 *  `(<<uint32 1>>,)`; undefined when the reply is not a color scheme. */
export function parsePortalColorSchemeReply(stdout: string): PortalColorScheme | undefined {
  const match = /^\(<{1,2}uint32 (\d+)>{1,2},\)$/.exec(stdout.trim())
  return match ? decodeColorScheme(match[1]) : undefined
}

/** Parses one `gdbus monitor` line; undefined for any other signal. */
export function parsePortalColorSchemeSignal(line: string): PortalColorScheme | undefined {
  const match =
    /^\/org\/freedesktop\/portal\/desktop: org\.freedesktop\.portal\.Settings\.SettingChanged \('org\.freedesktop\.appearance', 'color-scheme', <uint32 (\d+)>\)$/.exec(
      line.trim()
    )
  return match ? decodeColorScheme(match[1]) : undefined
}

async function readPortalColorScheme(): Promise<PortalColorScheme | undefined> {
  // ReadOne needs Settings portal version 2; older portals only offer Read.
  for (const method of ['ReadOne', 'Read']) {
    const result = await runProcess({
      program: 'gdbus',
      args: [
        'call',
        ...PORTAL_ARGS,
        '--timeout',
        '5',
        '--method',
        `org.freedesktop.portal.Settings.${method}`,
        'org.freedesktop.appearance',
        'color-scheme'
      ],
      timeoutMs: 10_000,
      maxOutputBytes: 4096
    })
    if (result.code === 0) {
      return parsePortalColorSchemeReply(result.stdout)
    }
  }
  return undefined
}

/**
 * Follows the desktop color scheme through the XDG settings portal with GLib's gdbus. Without
 * gdbus, a session bus or the portal it reports nothing, so Electron's own resolution stays.
 */
export function watchLinuxPortalColorScheme(
  onChange: (scheme: PortalColorScheme) => void
): () => void {
  let stopped = false
  let changed = false
  const monitor = spawnProcess({
    program: 'gdbus',
    args: ['monitor', ...PORTAL_ARGS],
    stdio: ['ignore', 'pipe', 'ignore']
  })
  monitor.on('error', () => {})
  let pending = ''
  monitor.stdout?.setEncoding('utf8')
  monitor.stdout?.on('error', () => {})
  monitor.stdout?.on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      const scheme = parsePortalColorSchemeSignal(line)
      if (scheme !== undefined && !stopped) {
        changed = true
        onChange(scheme)
      }
    }
  })

  readPortalColorScheme()
    .then((scheme) => {
      // A change signal can overtake the read reply, which then carries the older value.
      if (scheme !== undefined && !stopped && !changed) {
        onChange(scheme)
      }
    })
    .catch(() => {})

  const stop = () => {
    stopped = true
    process.removeListener('exit', stop)
    monitor.kill()
  }
  // Why: gdbus monitor would otherwise outlive Orca until its next write hits the closed pipe.
  process.once('exit', stop)
  return stop
}
