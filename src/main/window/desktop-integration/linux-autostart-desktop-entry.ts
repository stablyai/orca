import { posix as path } from 'node:path'
import { START_MINIMIZED_ARG } from '../../../shared/app-lifecycle/launch/start-minimized-argv'

const LINUX_AUTOSTART_DESKTOP_FILENAME = 'orca-ide.desktop'
const DESKTOP_ENTRY_SECTION_HEADER = '[Desktop Entry]'

export function resolveLinuxAutostartDesktopFilePath(
  env: Readonly<Record<string, string | undefined>>,
  homedir: string
): string {
  const xdgConfigHome = env.XDG_CONFIG_HOME
  const configRoot =
    xdgConfigHome && path.isAbsolute(xdgConfigHome) ? xdgConfigHome : path.join(homedir, '.config')
  return path.join(configRoot, 'autostart', LINUX_AUTOSTART_DESKTOP_FILENAME)
}

export function resolveLinuxSystemAutostartDesktopFilePaths(
  env: Readonly<Record<string, string | undefined>>
): string[] {
  const configDirs = env.XDG_CONFIG_DIRS || '/etc/xdg'
  return [...new Set(configDirs.split(':').filter((dir) => path.isAbsolute(dir)))].map((dir) =>
    path.join(dir, 'autostart', LINUX_AUTOSTART_DESKTOP_FILENAME)
  )
}

export function resolveLinuxAutostartExecPath(
  env: Readonly<Record<string, string | undefined>>,
  execPath: string
): string {
  // AppImage mounts into an ephemeral /tmp/.mount_* directory; point autostart at the outer AppImage.
  const appImagePath = env.APPIMAGE
  const resolved = appImagePath && appImagePath.length > 0 ? appImagePath : execPath
  if (!path.isAbsolute(resolved) || /[\r\n\0]/.test(resolved)) {
    throw new Error('Invalid executable path for Linux autostart entry.')
  }
  return resolved
}

export function escapeFreedesktopExecArg(value: string): string {
  if (value.length === 0 || /[\r\n\0]/.test(value)) {
    throw new Error('Invalid argument for Linux autostart entry.')
  }
  const escaped = value
    .replaceAll('%', '%%')
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('`', '\\`')
    .replaceAll('$', '\\$')
  return `"${escaped}"`.replaceAll('\\', '\\\\').replaceAll('\t', '\\t')
}

function decodeDesktopEntryString(value: string): string | null {
  const escapes: Readonly<Record<string, string>> = {
    s: ' ',
    n: '\n',
    t: '\t',
    r: '\r',
    '\\': '\\'
  }
  let decoded = ''
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== '\\') {
      decoded += value[i]
      continue
    }
    const replacement = escapes[value[++i]]
    if (replacement === undefined) {
      return null
    }
    decoded += replacement
  }
  return decoded
}

export function tokenizeFreedesktopExec(execValue: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inToken = false
  let quote: '"' | "'" | null = null

  for (let i = 0; i < execValue.length; i++) {
    const ch = execValue[i]
    if (quote === '"') {
      if (ch === '\\' && i + 1 < execValue.length) {
        const next = execValue[i + 1]
        if (next === '"' || next === '`' || next === '$' || next === '\\') {
          current += next
          i++
          continue
        }
      }
      if (ch === '"') {
        quote = null
        continue
      }
      current += ch
      continue
    }
    if (quote === "'") {
      if (ch === "'") {
        quote = null
        continue
      }
      current += ch
      continue
    }
    if (ch === ' ' || ch === '\t') {
      if (inToken) {
        tokens.push(current)
        current = ''
        inToken = false
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      inToken = true
      continue
    }
    if (ch === '\\' && i + 1 < execValue.length) {
      current += execValue[i + 1]
      inToken = true
      i++
      continue
    }
    current += ch
    inToken = true
  }

  if (quote !== null) {
    return []
  }
  if (inToken) {
    tokens.push(current)
  }
  return tokens.map((token) => token.replaceAll('%%', '%'))
}

export function buildLinuxAutostartDesktopEntry(execPath: string, startMinimized: boolean): string {
  const execLine = startMinimized
    ? `${escapeFreedesktopExecArg(execPath)} ${START_MINIMIZED_ARG}`
    : escapeFreedesktopExecArg(execPath)
  return [
    DESKTOP_ENTRY_SECTION_HEADER,
    'Type=Application',
    'Version=1.0',
    'Name=Orca',
    'GenericName=IDE',
    'Comment=Next-gen IDE for parallel agentic development',
    `Exec=${execLine}`,
    'Icon=orca-ide',
    'Terminal=false',
    'StartupWMClass=orca',
    'X-GNOME-Autostart-enabled=true',
    'X-Orca-Managed-Autostart=true',
    ''
  ].join('\n')
}

export function parseLinuxAutostartDesktopEntry(content: string): {
  openAtLogin: boolean
  startMinimized: boolean
  tryExec?: string
} {
  let inDesktopEntry = false
  let hidden: string | null = null
  let gnomeAutostartEnabled: string | null = null
  let execValue: string | null = null
  let tryExec: string | null = null

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith('#')) {
      continue
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      inDesktopEntry = line === DESKTOP_ENTRY_SECTION_HEADER
      continue
    }
    if (!inDesktopEntry) {
      continue
    }
    const separatorIndex = rawLine.indexOf('=')
    if (separatorIndex <= 0) {
      continue
    }
    const key = rawLine.slice(0, separatorIndex).trim()
    const value = rawLine.slice(separatorIndex + 1).trimStart()
    if (key === 'Hidden') {
      hidden = value
    } else if (key === 'X-GNOME-Autostart-enabled') {
      gnomeAutostartEnabled = value
    } else if (key === 'Exec') {
      execValue = decodeDesktopEntryString(value)
    } else if (key === 'TryExec') {
      tryExec = decodeDesktopEntryString(value)
      if (tryExec === null) {
        return { openAtLogin: false, startMinimized: false }
      }
    }
  }

  if (hidden?.toLowerCase() === 'true' || gnomeAutostartEnabled?.toLowerCase() === 'false') {
    return { openAtLogin: false, startMinimized: false }
  }
  if (!execValue) {
    return { openAtLogin: false, startMinimized: false }
  }
  const tokens = tokenizeFreedesktopExec(execValue)
  if (tokens.length === 0) {
    return { openAtLogin: false, startMinimized: false }
  }
  return {
    openAtLogin: true,
    startMinimized: tokens.slice(1).includes(START_MINIMIZED_ARG),
    ...(tryExec ? { tryExec } : {})
  }
}
