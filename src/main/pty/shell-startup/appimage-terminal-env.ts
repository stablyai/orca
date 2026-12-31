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
  return (
    entry.startsWith(appDir) &&
    (entry.length === appDir.length || entry.charCodeAt(appDir.length) === 47)
  )
}

function removeAppDirPathEntries(value: string | undefined, appDir: string): string | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!value.includes(appDir)) {
    return value.length > 0 ? value : undefined
  }
  const parts = value.split(delimiter)
  let kept = ''
  let hasKept = false
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    if (!isInsideAppDir(entry, appDir)) {
      kept = hasKept ? `${kept}${delimiter}${entry}` : entry
      hasKept = true
    }
  }
  return kept.length > 0 ? kept : undefined
}

// Keep in sync with APPIMAGE_RUNTIME_ENV_KEYS / APPDIR_PATH_LIST_ENV_KEYS above.
function isAppImageRuntimeEnvKey(key: string): boolean {
  return (
    key === 'APPIMAGE' ||
    key === 'APPDIR' ||
    key === 'ARGV0' ||
    key === 'OWD' ||
    key === 'APPIMAGE_LIBRARY_PATH'
  )
}

function isAppDirPathListEnvKey(key: string): boolean {
  return (
    key === 'PATH' ||
    key === 'LD_LIBRARY_PATH' ||
    key === 'XDG_DATA_DIRS' ||
    key === 'GSETTINGS_SCHEMA_DIR'
  )
}

function ownEnvValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  return Object.hasOwn(env, key) ? env[key] : undefined
}

export function envWithoutAppImageRuntime(env: NodeJS.ProcessEnv): Record<string, string> {
  const copy: Record<string, string> = {}
  const isLinux = process.platform === 'linux'
  const rawAppDir = isLinux ? ownEnvValue(env, 'APPDIR') : undefined
  const stripAppImage =
    isLinux && Boolean(ownEnvValue(env, 'APPIMAGE') || rawAppDir || ownEnvValue(env, 'ARGV0'))
  const appDir = stripAppImage ? normalizeAppDir(rawAppDir) : null
  const appDirPrefix = appDir !== null ? `${appDir}/` : ''
  for (const key in env) {
    if (!Object.hasOwn(env, key)) {
      continue
    }
    const value = env[key]
    if (value === undefined) {
      continue
    }
    if (isLinux && key === 'CHROME_DESKTOP' && value === ORCA_CHROME_DESKTOP) {
      continue
    }
    if (stripAppImage) {
      if (isAppImageRuntimeEnvKey(key)) {
        continue
      }
      if (appDir !== null && isAppDirPathListEnvKey(key)) {
        const stripped =
          key === 'XDG_DATA_DIRS' &&
          value.startsWith(appDirPrefix) &&
          value.endsWith(APPRUN_XDG_DATA_DIRS_SUFFIX)
            ? value.slice(0, -APPRUN_XDG_DATA_DIRS_SUFFIX.length)
            : value
        const cleaned = removeAppDirPathEntries(stripped, appDir)
        if (cleaned !== undefined) {
          copy[key] = cleaned
        }
        continue
      }
    }
    copy[key] = value
  }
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
