import { mkdirSync } from 'node:fs'
import { win32 } from 'node:path'
import { runProcess } from '@orca/process-host'
import { windowsPowerShellPath } from '@orca/process-host/windows-system-binary'
import { POWERSHELL_UTF8_OUTPUT_PREAMBLE } from '../../../shared/shell/launch/powershell-command-encoding'

export type WindowsAppDataPathHost = {
  getPath(name: 'appData'): string
  setPath(name: 'appData' | 'userData', value: string): void
  getName(): string
  commandLine: { hasSwitch(name: string): boolean }
}

let nativeAppDataPath: Promise<string> | null = null

export function deriveWindowsAppDataPath(env: NodeJS.ProcessEnv): string {
  const appData = env.APPDATA?.trim()
  if (appData && win32.isAbsolute(appData)) {
    return appData
  }
  const userProfile = env.USERPROFILE?.trim()
  if (userProfile && win32.isAbsolute(userProfile)) {
    return win32.join(userProfile, 'AppData', 'Roaming')
  }
  throw new Error(
    'Orca could not find the Windows roaming AppData folder: Windows did not report it, and neither APPDATA nor USERPROFILE is set.'
  )
}

function readNativeAppDataPath(host: WindowsAppDataPathHost): string | null {
  try {
    return host.getPath('appData') || null
  } catch {
    return null
  }
}

/** Native tools can read the registered folder even when the process redirects APPDATA. */
export function getWindowsRoamingAppDataPath(): Promise<string> {
  // Node hosts lack Electron's native path provider.
  return (nativeAppDataPath ??= runProcess({
    program: windowsPowerShellPath(),
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `${POWERSHELL_UTF8_OUTPUT_PREAMBLE}[Environment]::GetFolderPath('ApplicationData', 'DoNotVerify')`
    ],
    timeoutMs: 5000
  })
    .then(({ code, stdout }) => {
      const folder = stdout.trim()
      if (code !== 0 || !win32.isAbsolute(folder)) {
        throw new Error('Windows did not report its Roaming AppData folder.')
      }
      return folder
    })
    .catch((error: unknown) => {
      nativeAppDataPath = null
      throw error
    }))
}

/** Pin Windows profile paths before resolution: absent SSH/user profiles can make Chromium dereference null before Crashpad connects. */
export function ensureWindowsAppDataPath(
  host: WindowsAppDataPathHost,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32') {
    return
  }
  let appData = readNativeAppDataPath(host)
  if (appData) {
    nativeAppDataPath = Promise.resolve(appData)
  }
  if (!appData) {
    appData = deriveWindowsAppDataPath(env)
    mkdirSync(appData, { recursive: true })
    host.setPath('appData', appData)
  }
  // Preserve userData already resolved from an explicit switch.
  if (host.commandLine.hasSwitch('user-data-dir')) {
    return
  }
  // Use Electron's own value while bypassing its unsafe provider.
  host.setPath('userData', win32.join(appData, host.getName()))
}
