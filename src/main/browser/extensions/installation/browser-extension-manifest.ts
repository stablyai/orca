import { readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve } from 'node:path'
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : null
}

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

async function readJson(path: string): Promise<unknown> {
  return parseBrowserExtensionJson(await readFile(path, 'utf8'))
}

// Chrome i18n message and placeholder names allow ASCII letters, digits, _, @, and -;
// non-greedy matching stops at each token's closing `__` (matching Chromium's find("__")).
const MSG_TOKEN_PATTERN = /__MSG_([A-Za-z0-9_@-]+?)__/g
const PLACEHOLDER_OR_DOLLAR_PATTERN = /\$\$|\$([A-Za-z0-9_@-]+)\$/g

function expandLocalizedMessage(record: Record<string, unknown>, message: string): string {
  const placeholders = new Map(
    Object.entries(asRecord(record.placeholders) ?? {}).map(([name, placeholder]) => [
      name.toLowerCase(),
      asRecord(placeholder)?.content
    ])
  )
  return message.replace(PLACEHOLDER_OR_DOLLAR_PATTERN, (whole, name?: string) => {
    if (name === undefined) {
      return '$'
    }
    const content = placeholders.get(name.toLowerCase())
    return typeof content === 'string' ? content : whole
  })
}

/** Why: store manifests use `__MSG_key__` tokens; Settings and commands.getAll must show real text. */
export async function localizeManifestString(
  directory: string,
  manifest: Record<string, unknown>,
  value: string
): Promise<string> {
  const locale = manifest.default_locale
  if (typeof locale !== 'string' || !/__MSG_[A-Za-z0-9_@-]+?__/.test(value)) {
    return value
  }
  const messagesPath = resolveInsideExtensionDirectory(
    directory,
    join('_locales', locale, 'messages.json')
  )
  if (!messagesPath) {
    return value
  }
  try {
    const messages = asRecord(await readJson(messagesPath)) ?? {}
    const byLowerKey = new Map<string, Record<string, unknown>>()
    for (const [key, entry] of Object.entries(messages)) {
      const record = asRecord(entry)
      const lower = key.toLowerCase()
      if (record && typeof record.message === 'string' && !byLowerKey.has(lower)) {
        byLowerKey.set(lower, record)
      }
    }
    return value.replace(MSG_TOKEN_PATTERN, (whole, key: string) => {
      const record = byLowerKey.get(key.toLowerCase())
      return record && typeof record.message === 'string'
        ? expandLocalizedMessage(record, record.message)
        : whole
    })
  } catch {
    // Fall back to the raw value.
    return value
  }
}

function pickIconPath(manifest: Record<string, unknown>): string | null {
  const action = asRecord(manifest.action) ?? asRecord(manifest.browser_action)
  const candidates = asRecord(manifest.icons) ?? asRecord(action?.default_icon)
  if (!candidates) {
    return typeof action?.default_icon === 'string' ? action.default_icon : null
  }
  const sized = Object.entries(candidates)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([size, path]) => ({ size: Number.parseInt(size, 10) || 0, path }))
    .sort((a, b) => a.size - b.size)
  const fitting = sized.filter((icon) => icon.size <= PREFERRED_ICON_SIZE)
  return (fitting.at(-1) ?? sized.at(-1))?.path ?? null
}

export async function readBrowserExtensionManifest(
  directory: string
): Promise<BrowserExtensionManifestSummary> {
  const manifest = asRecord(await readJson(join(directory, 'manifest.json')))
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
    name: await localizeManifestString(directory, manifest, manifest.name),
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
