import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'

const TERMINAL_BROWSER_OPEN_SHIM_RELATIVE_DIR = join('cli', 'browser-open-shim')
const TERMINAL_BROWSER_OPEN_SHIM_ENABLED_FILE = 'enabled'
const preparedShimDirs = new Set<string>()

function renderPosixUrlOpenShim(fallbackExecutable: string): string {
  return `#!/bin/sh
if [ "$#" -eq 1 ] && [ -n "$ORCA_BROWSER_SHIM_DIR" ] && [ -f "$ORCA_BROWSER_SHIM_DIR/${TERMINAL_BROWSER_OPEN_SHIM_ENABLED_FILE}" ]; then
  case "$1" in
    http://*|https://*)
      if [ -n "$ORCA_BROWSER_OPEN_CLI" ] && "$ORCA_BROWSER_OPEN_CLI" open-url --url "$1" >/dev/null 2>&1; then
        exit 0
      fi
      ;;
  esac
fi
exec ${fallbackExecutable} "$@"
`
}

/** Updates the live flag file checked by the terminal `open`/`xdg-open` shim so existing terminals react immediately. */
export async function syncTerminalBrowserOpenShimEnabled(
  userDataPath: string,
  enabled: boolean,
  platform: NodeJS.Platform = process.platform
): Promise<void> {
  if (platform !== 'darwin' && platform !== 'linux') {
    return
  }
  const shimDir = join(userDataPath, TERMINAL_BROWSER_OPEN_SHIM_RELATIVE_DIR)
  const flagPath = join(shimDir, TERMINAL_BROWSER_OPEN_SHIM_ENABLED_FILE)
  try {
    if (enabled) {
      await mkdir(shimDir, { recursive: true })
      await writeFile(flagPath, '1\n', 'utf8')
    } else {
      await rm(flagPath, { force: true })
    }
  } catch {
    // Best effort: missing flag falls back to the OS opener.
  }
}

/** Creates an `open`/`xdg-open` shim that routes bare http(s) URLs to Orca's browser when enabled and passes everything else through. */
export async function ensureTerminalBrowserOpenShimDir(
  userDataPath: string,
  enabled: boolean,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  if (platform !== 'darwin' && platform !== 'linux') {
    return null
  }
  const shimDir = join(userDataPath, TERMINAL_BROWSER_OPEN_SHIM_RELATIVE_DIR)
  const cacheKey = `${platform}:${shimDir}`
  if (!preparedShimDirs.has(cacheKey)) {
    const commandName = platform === 'darwin' ? 'open' : 'xdg-open'
    const fallback = platform === 'darwin' ? '/usr/bin/open' : '/usr/bin/xdg-open'
    const shimPath = join(shimDir, commandName)
    try {
      await mkdir(shimDir, { recursive: true })
      await writeFile(shimPath, renderPosixUrlOpenShim(fallback), { encoding: 'utf8', mode: 0o755 })
      await chmod(shimPath, 0o755)
      preparedShimDirs.add(cacheKey)
    } catch {
      return null
    }
  }
  await syncTerminalBrowserOpenShimEnabled(userDataPath, enabled, platform)
  return shimDir
}

/** One executable that takes the URL: tools like Expo and Claude spawn BROWSER without a shell (#21956). */
export function resolveTerminalBrowserCommand(
  cliLauncher: string | null,
  platform: NodeJS.Platform = process.platform
): string {
  if (!cliLauncher) {
    return 'orca'
  }
  // Why: xdg-open splits BROWSER on spaces and ':', Python reads '%s' as a template, gh eats '\'.
  if (platform !== 'win32' && !/[\s:]|%s/.test(cliLauncher)) {
    return cliLauncher
  }
  // The launcher's directory was just put first on PATH, so its bare name reaches it.
  return (platform === 'win32' ? win32 : posix).basename(cliLauncher)
}

/** Routes terminal CLI browser opens (`$BROWSER`, `open`/`xdg-open` shim) into Orca's browser. */
export function applyTerminalBrowserOpenEnv(
  baseEnv: Record<string, string>,
  opts: {
    routeBrowserOpensToClient?: boolean
    openSignInLinksInApp?: boolean
    isWsl?: boolean
    terminalBrowserOpenShimDir?: string | null
    terminalBrowserCommand: string
  }
): void {
  const routeToOrca = opts.routeBrowserOpensToClient === true || opts.openSignInLinksInApp === true
  if (routeToOrca && baseEnv.BROWSER === undefined && process.env.BROWSER === undefined) {
    baseEnv.BROWSER = opts.terminalBrowserCommand
  }
  delete baseEnv.ORCA_BROWSER_SHIM_DIR
  delete baseEnv.ORCA_BROWSER_OPEN_CLI
  if (!opts.isWsl && opts.terminalBrowserOpenShimDir) {
    const shimDir = opts.terminalBrowserOpenShimDir
    baseEnv.ORCA_BROWSER_SHIM_DIR = shimDir
    baseEnv.ORCA_BROWSER_OPEN_CLI = opts.terminalBrowserCommand
    const entries = (baseEnv.PATH ?? '')
      .split(':')
      .filter((entry) => entry.length > 0 && entry !== shimDir)
    baseEnv.PATH = [shimDir, ...entries].join(':')
  }
}
