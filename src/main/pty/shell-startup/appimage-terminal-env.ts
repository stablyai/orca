import { delimiter } from 'node:path'

const APPIMAGE_RUNTIME_ENV_KEYS = [
  'APPIMAGE',
  'APPDIR',
  'ARGV0',
  'OWD',
  'APPIMAGE_LIBRARY_PATH'
] as const

// AppImage loader, data and GSettings schema paths must not shadow the host's in user shells.
const APPDIR_PATH_LIST_ENV_KEYS = [
  'PATH',
  'LD_LIBRARY_PATH',
  'XDG_DATA_DIRS',
  'GSETTINGS_SCHEMA_DIR'
] as const

// Electron exports package.json's desktopName; Chromium children would adopt it as their window class.
const ORCA_CHROME_DESKTOP = 'orca-ide.desktop'

// electron-builder's AppRun exports XDG_DATA_DIRS="$APPDIR/usr/share/[:inherited]" + this suffix.
const APPRUN_XDG_DATA_DIRS_SUFFIX = ':/usr/share/gnome:/usr/local/share/:/usr/share/'

function normalizeAppDir(value: string | undefined): string | null {
  const trimmed = value?.trim().replace(/\/+$/, '') ?? ''
  return trimmed.startsWith('/') ? trimmed : null
}

function isInsideAppDir(entry: string, appDir: string): boolean {
  const normalized = entry.replace(/\/+$/, '')
  return normalized === appDir || normalized.startsWith(`${appDir}/`)
}

function removeAppDirPathEntries(value: string | undefined, appDir: string): string | undefined {
  if (value === undefined) {
    return undefined
  }
  const cleaned = value
    .split(delimiter)
    .filter((entry) => !isInsideAppDir(entry, appDir))
    .join(delimiter)
  return cleaned.length > 0 ? cleaned : undefined
}

export function envWithoutAppImageRuntime(env: NodeJS.ProcessEnv): Record<string, string> {
  const copy: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      copy[key] = value
    }
  }
  removeAppImageRuntimeEnv(copy)
  return copy
}

export function removeOwnAppImageMountFromPath(value: string): string {
  const appDir = process.platform === 'linux' ? normalizeAppDir(process.env.APPDIR) : null
  return appDir ? (removeAppDirPathEntries(value, appDir) ?? '') : value
}

export function removeAppImageRuntimeEnv(env: NodeJS.ProcessEnv): void {
  if (process.platform !== 'linux') {
    return
  }
  if (env.CHROME_DESKTOP === ORCA_CHROME_DESKTOP) {
    delete env.CHROME_DESKTOP
  }
  if (!env.APPIMAGE && !env.APPDIR && !env.ARGV0) {
    return
  }

  // Exported ARGV0 makes zsh invoke host commands under the AppImage name.
  const appDir = normalizeAppDir(env.APPDIR)
  if (appDir) {
    const xdgDataDirs = env.XDG_DATA_DIRS
    if (
      xdgDataDirs?.startsWith(`${appDir}/`) &&
      xdgDataDirs.endsWith(APPRUN_XDG_DATA_DIRS_SUFFIX)
    ) {
      env.XDG_DATA_DIRS = xdgDataDirs.slice(0, -APPRUN_XDG_DATA_DIRS_SUFFIX.length)
    }
    for (const key of APPDIR_PATH_LIST_ENV_KEYS) {
      const cleaned = removeAppDirPathEntries(env[key], appDir)
      if (cleaned === undefined) {
        delete env[key]
      } else {
        env[key] = cleaned
      }
    }
  }

  for (const key of APPIMAGE_RUNTIME_ENV_KEYS) {
    delete env[key]
  }
}
