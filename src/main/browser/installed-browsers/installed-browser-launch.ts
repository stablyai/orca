import { spawnProcess } from '@orca/process-host'
import type { ChildProcess } from 'node:child_process'
import type {
  InstalledBrowser,
  InstalledBrowserOpenResult
} from '../../../shared/browser/installed-browsers/installed-browser'
import { envWithoutAppImageRuntime } from '../../pty/shell-startup/appimage-terminal-env'
import type { LaunchableInstalledBrowser } from './launchable-installed-browser'

const DETECTION_CACHE_MS = 60_000

type DetectInstalledBrowsers = () => Promise<LaunchableInstalledBrowser[]>
type StartedBrowserProcess = {
  once(event: 'spawn' | 'error', listener: () => void): unknown
  unref(): void
}
type StartBrowserProcess = (program: string, args: string[]) => StartedBrowserProcess

async function detectForPlatform(): Promise<LaunchableInstalledBrowser[]> {
  if (process.platform === 'win32') {
    return (await import('./windows-installed-browsers')).detectWindowsInstalledBrowsers()
  }
  if (process.platform === 'darwin') {
    return (await import('./macos-installed-browsers')).detectMacosInstalledBrowsers()
  }
  return (await import('./linux-installed-browsers')).detectLinuxInstalledBrowsers()
}

function startDetachedBrowser(program: string, args: string[]): ChildProcess {
  return spawnProcess({
    program,
    args,
    detached: true,
    stdio: 'ignore',
    // AppImage exports ARGV0, APPDIR, and mount PATH entries that a launched browser must not inherit.
    env: process.platform === 'linux' ? envWithoutAppImageRuntime(process.env) : process.env
  })
}

function waitForSpawn(child: StartedBrowserProcess): Promise<boolean> {
  return new Promise((resolve) => {
    child.once('spawn', () => {
      child.unref()
      resolve(true)
    })
    child.once('error', () => resolve(false))
  })
}

export function createInstalledBrowserLauncher(
  detect: DetectInstalledBrowsers = detectForPlatform,
  start: StartBrowserProcess = startDetachedBrowser,
  now: () => number = Date.now
) {
  let cached: { at: number; browsers: Promise<LaunchableInstalledBrowser[]> } | null = null

  const detectCached = (fresh: boolean): Promise<LaunchableInstalledBrowser[]> => {
    if (fresh || !cached || now() - cached.at > DETECTION_CACHE_MS) {
      const browsers = detect().catch(() => [])
      cached = { at: now(), browsers }
    }
    return cached.browsers
  }

  const list = async (): Promise<InstalledBrowser[]> =>
    (await detectCached(true)).map(({ id, name }) => ({ id, name }))

  // The renderer names a detected browser by id only; main alone picks the program it runs.
  const open = async (id: unknown, rawUrl: unknown): Promise<InstalledBrowserOpenResult> => {
    let url: URL
    try {
      url = new URL(String(rawUrl))
    } catch {
      return { ok: false, reason: 'invalid-url' }
    }
    if (typeof rawUrl !== 'string' || (url.protocol !== 'https:' && url.protocol !== 'http:')) {
      return { ok: false, reason: 'invalid-url' }
    }
    const browser =
      (await detectCached(false)).find((candidate) => candidate.id === id) ??
      (await detectCached(true)).find((candidate) => candidate.id === id)
    if (!browser) {
      return { ok: false, reason: 'not-installed' }
    }
    try {
      const started = await waitForSpawn(start(browser.program, browser.argsFor(url.toString())))
      return started ? { ok: true } : { ok: false, reason: 'launch-failed' }
    } catch {
      return { ok: false, reason: 'launch-failed' }
    }
  }

  return { list, open }
}

let launcher: ReturnType<typeof createInstalledBrowserLauncher> | null = null

export function installedBrowserLauncher(): ReturnType<typeof createInstalledBrowserLauncher> {
  launcher ??= createInstalledBrowserLauncher()
  return launcher
}
