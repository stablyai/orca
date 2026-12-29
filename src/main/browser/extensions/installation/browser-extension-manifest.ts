import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
import { asPlainRecord as asRecord } from '#shared/validation/plain-record'
import {
  fileTooLargeError,
  openLocalRegularFile,
  readLocalFileBounded
} from '../../../filesystem/local-file-io/local-regular-file-read'
import { parseBrowserExtensionJson } from './browser-extension-json'

export type BrowserExtensionManifestSummary = {
  name: string
  version: string
  iconPath: string | null
  permissions: string[]
  hostPermissions: string[]
  optionsPage: string | null
}

const ICON_MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
}
const MAX_ICON_BYTES = 512 * 1024
const PREFERRED_ICON_SIZE = 128

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : []
}

function isHostPermission(permission: string): boolean {
  return permission === '<all_urls>' || permission.includes('://')
}

const IS_WINDOWS = process.platform === 'win32'

/** Mirrors Chromium's FilePath::ReferencesParent per segment. Its IS_WIN branch: only dots and
 *  whitespace, holding `..` (`...`, `.. `). Its POSIX branch: exactly `..`. `..assets` is a child. */
export function isParentDirectorySegment(segment: string): boolean {
  if (!IS_WINDOWS) {
    return segment === '..'
  }
  return segment.includes('..') && /^[. \t\r\n]*$/.test(segment)
}

/** Windows splits on `\` and `/`, as Chromium's IS_WIN separators do; POSIX looks for a `/`-bounded
 *  `..` without splitting, which keeps long crafted names cheap. */
export function referencesParentDirectory(path: string): boolean {
  if (!IS_WINDOWS) {
    return /(?:^|\/)\.\.(?:\/|$)/.test(path)
  }
  return (
    path.includes('..') && path.split(/[\\/]/).some((segment) => isParentDirectorySegment(segment))
  )
}

/** Resolves only paths that stay inside the extension folder; an inner `..` may stay inside.
 *  Why: resolve() collapses every real `..`, so one left in `rel` (or a Win32 alias such as
 *  `.. `) is an escape. */
export function resolveInsideExtensionDirectory(
  directory: string,
  relativePath: string
): string | null {
  const target = resolve(directory, relativePath.replace(/^\/+/, ''))
  const rel = relative(resolve(directory), target)
  return rel && !isAbsolute(rel) && !referencesParentDirectory(rel) ? target : null
}

const MAX_MANIFEST_BYTES = 8 * 1024 * 1024
const MAX_MESSAGES_BYTES = 2 * 1024 * 1024
export const MAX_LOCALIZED_CHARS = 4096
export const MAX_LOCALIZED_BATCH_CHARS = 256 * 1024
const MESSAGE_TOKEN = /__MSG_(?!__)([\w@]+?)__/g

async function readMetadata(path: string, limit: number): Promise<Record<string, unknown> | null> {
  const { handle, stats } = await openLocalRegularFile(path)
  try {
    if (stats.size > limit) {
      throw fileTooLargeError(stats.size, limit)
    }
    const bytes = await readLocalFileBounded(handle, limit, stats.size)
    return asRecord(parseBrowserExtensionJson(bytes.toString('utf8')))
  } finally {
    await handle.close()
  }
}

// A tiny name can repeat a large message, which can itself repeat a large placeholder.
function substitute(
  value: string,
  pattern: RegExp,
  values: ReadonlyMap<string, unknown>
): string | undefined {
  let remaining = MAX_LOCALIZED_CHARS - value.length
  const result = value.replace(pattern, (token: string, key: string) => {
    const replacement = values.get(key.toLowerCase())
    if (remaining < 0 || typeof replacement !== 'string') {
      return token
    }
    remaining += token.length - replacement.length
    return remaining < 0 ? token : replacement
  })
  return remaining < 0 ? undefined : result
}

// Chromium resolves case collisions in key order, regardless of file order.
function messageKeys(
  source: Record<string, unknown>,
  wanted?: ReadonlySet<string>
): Map<string, string> {
  const keys = new Map<string, string>()
  for (const key of Object.keys(source)) {
    if (!/^[\w@]+$/.test(key)) {
      continue
    }
    const name = key.toLowerCase()
    if ((!wanted || wanted.has(name)) && key > (keys.get(name) ?? '')) {
      keys.set(name, key)
    }
  }
  return keys
}

export async function localizeExtensionStrings(
  directory: string,
  locale: string,
  values: string[]
): Promise<string[]> {
  const wanted = new Set(
    values.flatMap((value) =>
      [...value.matchAll(MESSAGE_TOKEN)].map((match) => match[1].toLowerCase())
    )
  )
  if (!wanted.size) {
    return values
  }
  const path = resolveInsideExtensionDirectory(directory, join('_locales', locale, 'messages.json'))
  if (!path) {
    return values
  }
  try {
    const catalog = (await readMetadata(path, MAX_MESSAGES_BYTES)) ?? {}
    const messages = new Map<string, string | undefined>()
    for (const [name, key] of messageKeys(catalog, wanted)) {
      const record = asRecord(catalog[key])
      if (typeof record?.message !== 'string' || record.message.length > MAX_LOCALIZED_CHARS) {
        continue
      }
      const entries = asRecord(record.placeholders) ?? {}
      const placeholders = new Map<string, unknown>()
      for (const [id, spelling] of messageKeys(entries)) {
        placeholders.set(id, asRecord(entries[spelling])?.content)
      }
      messages.set(name, substitute(record.message, /\$([\w@]+)\$/g, placeholders))
    }
    let remaining = MAX_LOCALIZED_BATCH_CHARS
    return values.map((value) => {
      const label = substitute(value, MESSAGE_TOKEN, messages)
      if (label === undefined || label.length > remaining) {
        return value
      }
      remaining -= label.length
      return label
    })
  } catch {
    return values
  }
}

function pickIconPath(manifest: Record<string, unknown>): string | null {
  const action = asRecord(manifest.action) ?? asRecord(manifest.browser_action)
  const candidates = asRecord(manifest.icons) ?? asRecord(action?.default_icon)
  if (!candidates) {
    return typeof action?.default_icon === 'string' ? action.default_icon : null
  }
  let largest: { size: number; path: string } | undefined
  let fitting: typeof largest
  for (const key in candidates) {
    const path = candidates[key]
    if (!Object.hasOwn(candidates, key) || typeof path !== 'string') {
      continue
    }
    const size = Number.parseInt(key, 10) || 0
    if (!largest || size >= largest.size) {
      largest = { size, path }
    }
    if (size <= PREFERRED_ICON_SIZE && (!fitting || size >= fitting.size)) {
      fitting = { size, path }
    }
  }
  return (fitting ?? largest)?.path ?? null
}

export function summarizeBrowserExtensionManifest(
  manifest: Record<string, unknown> | null
): BrowserExtensionManifestSummary {
  if (!manifest || typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
    throw new Error('manifest.json needs a name and a version')
  }
  const permissions = stringList(manifest.permissions)
  const optionsUi = asRecord(manifest.options_ui)
  const optionsPage =
    typeof optionsUi?.page === 'string'
      ? optionsUi.page
      : typeof manifest.options_page === 'string'
        ? manifest.options_page
        : null
  return {
    name: manifest.name,
    version: manifest.version,
    iconPath: pickIconPath(manifest),
    // MV2 lists hosts among permissions; MV3 moved them to host_permissions.
    permissions: permissions.filter((permission) => !isHostPermission(permission)),
    hostPermissions: [
      ...permissions.filter(isHostPermission),
      ...stringList(manifest.host_permissions)
    ],
    optionsPage
  }
}

export async function readBrowserExtensionManifest(
  directory: string,
  onLocalizing?: (raw: BrowserExtensionManifestSummary) => void
): Promise<BrowserExtensionManifestSummary> {
  const manifest = await readMetadata(join(directory, 'manifest.json'), MAX_MANIFEST_BYTES)
  const summary = summarizeBrowserExtensionManifest(manifest)
  if (
    typeof manifest?.default_locale === 'string' &&
    summary.name.length <= MAX_LOCALIZED_CHARS &&
    summary.name.includes('__MSG_')
  ) {
    onLocalizing?.(summary)
    const [name] = await localizeExtensionStrings(directory, manifest.default_locale, [
      summary.name
    ])
    summary.name = name
  }
  return summary
}

export async function readBrowserExtensionIconDataUrl(
  directory: string,
  iconPath: string | null
): Promise<string | null> {
  if (!iconPath) {
    return null
  }
  const absolute = resolveInsideExtensionDirectory(directory, iconPath)
  const mime = absolute ? ICON_MIME_BY_EXTENSION[extname(absolute).toLowerCase()] : undefined
  if (!absolute || !mime) {
    return null
  }
  try {
    if ((await stat(absolute)).size > MAX_ICON_BYTES) {
      return null
    }
    return `data:${mime};base64,${(await readFile(absolute)).toString('base64')}`
  } catch {
    return null
  }
}
