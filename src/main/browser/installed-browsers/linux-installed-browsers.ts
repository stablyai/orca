import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, relative, sep } from 'node:path'
import type { LaunchableInstalledBrowser } from './launchable-installed-browser'

const URL_FIELD_CODES = new Set(['%u', '%U', '%f', '%F'])
const DROPPED_FIELD_CODES = new Set(['%i', '%c', '%k'])

function unescapeKeyFileValue(value: string): string {
  return value.replace(/\\([sntr\\])/g, (_, code: string) =>
    code === 's' ? ' ' : code === 'n' ? '\n' : code === 't' ? '\t' : code === 'r' ? '\r' : '\\'
  )
}

/** Splits an Exec value into arguments per the Desktop Entry spec's quoting rules; null when malformed. */
export function splitDesktopEntryExec(exec: string): string[] | null {
  const value = unescapeKeyFileValue(exec)
  const args: string[] = []
  let current = ''
  let inArg = false
  for (let index = 0; index < value.length; index++) {
    const char = value[index]
    if (char === '"') {
      inArg = true
      let closed = false
      for (index++; index < value.length; index++) {
        const quoted = value[index]
        if (quoted === '"') {
          closed = true
          break
        }
        if (quoted === '\\' && index + 1 < value.length && '"`$\\'.includes(value[index + 1])) {
          index++
          current += value[index]
          continue
        }
        current += quoted
      }
      if (!closed) {
        return null
      }
      continue
    }
    if (char === ' ' || char === '\t') {
      if (inArg) {
        args.push(current)
        current = ''
        inArg = false
      }
      continue
    }
    current += char
    inArg = true
  }
  if (inArg) {
    args.push(current)
  }
  return args
}

/** Fills an Exec's URL field codes with `url`, appending it when the entry names none. */
export function desktopEntryLaunchArgs(execArgs: readonly string[], url: string): string[] {
  let placedUrl = false
  const args: string[] = []
  for (const arg of execArgs) {
    if (URL_FIELD_CODES.has(arg)) {
      if (!placedUrl) {
        args.push(url)
        placedUrl = true
      }
      continue
    }
    if (DROPPED_FIELD_CODES.has(arg)) {
      continue
    }
    args.push(arg.replace(/%%|%[a-zA-Z]/g, (code) => (code === '%%' ? '%' : '')))
  }
  return placedUrl ? args : [...args, url]
}

type DesktopEntry = { name: string; exec: string; mimeTypes: string[] }

export function parseDesktopEntry(content: string): DesktopEntry | null {
  const fields = new Map<string, string>()
  let inMainGroup = false
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[')) {
      inMainGroup = trimmed === '[Desktop Entry]'
      continue
    }
    const separator = trimmed.indexOf('=')
    if (!inMainGroup || trimmed.startsWith('#') || separator <= 0) {
      continue
    }
    const key = trimmed.slice(0, separator).trim()
    if (!fields.has(key)) {
      fields.set(key, trimmed.slice(separator + 1).trim())
    }
  }
  const name = fields.get('Name')
  const exec = fields.get('Exec')
  if (
    fields.get('Type') !== 'Application' ||
    fields.get('Hidden') === 'true' ||
    fields.get('NoDisplay') === 'true' ||
    !name ||
    !exec
  ) {
    return null
  }
  const mimeTypes = (fields.get('MimeType') ?? '').split(';').filter(Boolean)
  return { name: unescapeKeyFileValue(name), exec, mimeTypes }
}

function applicationDirectories(env: NodeJS.ProcessEnv): string[] {
  const home = homedir()
  const dataHome = env.XDG_DATA_HOME || join(home, '.local', 'share')
  const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean)
  const roots = [
    dataHome,
    ...dataDirs,
    join(home, '.local', 'share', 'flatpak', 'exports', 'share'),
    '/var/lib/flatpak/exports/share',
    '/var/lib/snapd/desktop'
  ]
  return [...new Set(roots.map((root) => join(root, 'applications')))]
}

async function listDesktopFiles(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true })
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith('.desktop'))
      .map((entry) => join(entry.parentPath, entry.name))
  } catch {
    return []
  }
}

export async function detectLinuxInstalledBrowsers(
  env: NodeJS.ProcessEnv = process.env
): Promise<LaunchableInstalledBrowser[]> {
  const seenIds = new Set<string>()
  const browsers: LaunchableInstalledBrowser[] = []
  for (const directory of applicationDirectories(env)) {
    for (const file of await listDesktopFiles(directory)) {
      // The spec's desktop file id: the path under applications/ with separators as dashes.
      const desktopId = relative(directory, file).split(sep).join('-')
      if (seenIds.has(desktopId)) {
        continue
      }
      seenIds.add(desktopId)
      const entry = parseDesktopEntry(await readFile(file, 'utf8').catch(() => ''))
      const execArgs = entry ? splitDesktopEntryExec(entry.exec) : null
      if (
        !entry ||
        !execArgs?.length ||
        !entry.mimeTypes.some((mime) => /^x-scheme-handler\/https?$/.test(mime))
      ) {
        continue
      }
      browsers.push({
        id: `linux:${desktopId}`,
        name: entry.name,
        program: execArgs[0],
        argsFor: (url) => desktopEntryLaunchArgs(execArgs.slice(1), url)
      })
    }
  }
  return browsers
}
