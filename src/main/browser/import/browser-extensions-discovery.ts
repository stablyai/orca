import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isChromeExtensionId } from '#shared/browser/extensions/browser-extension-url'
import {
  CHROMIUM_BROWSERS,
  browserRootPath,
  isSafeBrowserProfileDirectory,
  type DetectedBrowser
} from '../cookies/sources/browser-cookie-source-profiles'
import { readProfileJson } from './browser-profile-json'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { translateMain } from '../../i18n/main-i18n'
import { isPlainRecord } from '#shared/validation/plain-record'

// Chromium ExtensionManifest::Location enum values.
const CHROME_LOCATION_UNPACKED = 4
const CHROME_LOCATION_COMPONENT = 5
const CHROME_LOCATION_COMMAND_LINE = 8
const CHROME_LOCATION_EXTERNAL_COMPONENT = 10

const MAX_PREFERENCES_BYTES = 32 * 1024 * 1024
const MAX_MESSAGES_BYTES = 2 * 1024 * 1024
const MAX_EXTENSION_NAME_CHARS = 128
const CHROME_WEB_STORE_UPDATE_HOST = 'clients2.google.com'

function clampExtensionName(name: string): string {
  const trimmed = name.trim()
  return trimmed.length > MAX_EXTENSION_NAME_CHARS
    ? `${sliceAtCodeUnitLimit(trimmed, MAX_EXTENSION_NAME_CHARS - 1)}…`
    : trimmed
}

export async function findSourceProfileDirectory(browser: DetectedBrowser): Promise<string | null> {
  const def = CHROMIUM_BROWSERS.find((entry) => entry.family === browser.family)
  const root = def ? (browser.rootPath ?? (await browserRootPath(def))) : null
  return root && isSafeBrowserProfileDirectory(browser.selectedProfile)
    ? join(root, browser.selectedProfile)
    : null
}

export type DiscoveredChromiumExtension =
  | { kind: 'installable'; id: string; name: string }
  | { kind: 'skipped'; id: string; name: string; reason: string }

export function isSafeRelativeSubpath(root: string, candidate: string): string | null {
  if (!candidate || candidate.includes('\0') || isAbsolute(candidate)) {
    return null
  }
  const resolvedRoot = resolve(root)
  const resolvedTarget = resolve(resolvedRoot, candidate)
  const rel = relative(resolvedRoot, resolvedTarget)
  return rel && !(rel === '..' || rel.startsWith(`..${sep}`)) && !isAbsolute(rel)
    ? resolvedTarget
    : null
}

async function isRealpathContained(root: string, candidate: string): Promise<boolean> {
  try {
    const [realRoot, realCandidate] = await Promise.all([realpath(root), realpath(candidate)])
    const rel = relative(realRoot, realCandidate)
    return Boolean(rel) && !(rel === '..' || rel.startsWith(`..${sep}`)) && !isAbsolute(rel)
  } catch {
    return false
  }
}

export async function resolveLocalizedExtensionName(
  rawName: string,
  profileDir: string,
  extensionPath: unknown,
  defaultLocale: unknown,
  signal?: AbortSignal
): Promise<string | undefined> {
  const match = /^__MSG_(.+)__$/.exec(rawName.trim())
  if (!match || typeof extensionPath !== 'string') {
    return rawName
  }
  const extensionsDir = join(profileDir, 'Extensions')
  const extensionRoot = isSafeRelativeSubpath(extensionsDir, extensionPath)
  if (!extensionRoot) {
    return rawName
  }
  if (!(await isRealpathContained(extensionsDir, extensionRoot))) {
    return undefined
  }

  const rawKey = match[1]
  const lowerKey = rawKey.toLowerCase()
  const localeSet = new Set<string>()
  if (typeof defaultLocale === 'string' && /^[A-Za-z0-9_-]+$/.test(defaultLocale)) {
    localeSet.add(defaultLocale)
  }
  localeSet.add('en')
  localeSet.add('en_US')

  for (const locale of localeSet) {
    signal?.throwIfAborted()
    const messageFile = join(extensionRoot, '_locales', locale, 'messages.json')
    if (!(await isRealpathContained(extensionsDir, messageFile))) {
      continue
    }
    signal?.throwIfAborted()
    const messages = await readProfileJson(messageFile, MAX_MESSAGES_BYTES)
    if (!messages) {
      continue
    }
    const direct = messages[rawKey]
    const entry = isPlainRecord(direct)
      ? direct
      : Object.entries(messages).find(([name]) => name.toLowerCase() === lowerKey)?.[1]
    if (isPlainRecord(entry) && typeof entry.message === 'string' && entry.message.trim()) {
      return clampExtensionName(entry.message)
    }
  }
  return rawName
}

function isChromiumExtensionDisabled(entry: Record<string, unknown>): boolean {
  if (entry.state === 0) {
    return true
  }
  if (Array.isArray(entry.disable_reasons)) {
    return entry.disable_reasons.length > 0
  }
  return typeof entry.disable_reasons === 'number' && entry.disable_reasons !== 0
}

function usesChromeWebStoreUpdates(updateUrl: unknown): boolean | undefined {
  if (updateUrl === undefined || updateUrl === '') {
    return undefined
  }
  try {
    return (
      typeof updateUrl === 'string' &&
      new URL(updateUrl).origin === `https://${CHROME_WEB_STORE_UPDATE_HOST}`
    )
  } catch {
    return false
  }
}

export async function readExtensionSettingsMap(
  profileDir: string
): Promise<Record<string, Record<string, unknown>> | null> {
  const files = await Promise.all([
    readProfileJson(join(profileDir, 'Preferences'), MAX_PREFERENCES_BYTES),
    readProfileJson(join(profileDir, 'Secure Preferences'), MAX_PREFERENCES_BYTES)
  ])
  const merged: Record<string, Record<string, unknown>> = Object.create(null)
  let foundFile = false
  for (const prefs of files) {
    if (!prefs) {
      continue
    }
    foundFile = true
    const extensions = isPlainRecord(prefs.extensions) ? prefs.extensions : null
    const settings = extensions && isPlainRecord(extensions.settings) ? extensions.settings : null
    if (!settings) {
      continue
    }
    for (const [id, entry] of Object.entries(settings)) {
      if (isChromeExtensionId(id) && isPlainRecord(entry)) {
        const previous = merged[id]
        merged[id] = previous ? { ...previous, ...entry } : { ...entry }
      }
    }
  }
  return foundFile ? merged : null
}

function isBuiltInExtension(entry: Record<string, unknown>): boolean {
  return (
    entry.location === CHROME_LOCATION_COMPONENT ||
    entry.location === CHROME_LOCATION_EXTERNAL_COMPONENT ||
    entry.location === CHROME_LOCATION_COMMAND_LINE ||
    entry.was_installed_by_default === true ||
    entry.was_installed_by_oem === true
  )
}

/** Without a profile folder nothing vouches for a row, so it has to name the store itself. */
function isOutsideWebStore(
  entry: Record<string, unknown>,
  updateUrl: unknown,
  fromProfile: boolean
): boolean {
  const storeUpdates = usesChromeWebStoreUpdates(updateUrl)
  return (
    entry.location === CHROME_LOCATION_UNPACKED ||
    entry.from_webstore === false ||
    storeUpdates === false ||
    (!fromProfile && !storeUpdates && entry.from_webstore !== true)
  )
}

function onlyWebStoreReason(): string {
  return translateMain(
    'browser.import.extensions.onlyChromeWebStore',
    'Only Chrome Web Store extensions can be imported'
  )
}

/** Classifies extensions found in a Chromium profile's preferences for batch Web Store import. */
export async function classifyChromiumProfileExtensions(
  settings: Record<string, Record<string, unknown>>,
  profileDir?: string,
  mode: 'import' | 'preview' | 'extensionNames' = 'import',
  signal?: AbortSignal
): Promise<DiscoveredChromiumExtension[]> {
  const results: DiscoveredChromiumExtension[] = []

  for (const [id, entry] of Object.entries(settings)) {
    signal?.throwIfAborted()
    if (isChromiumExtensionDisabled(entry)) {
      continue
    }

    const isInternalOrDefault = isBuiltInExtension(entry)
    const manifest = isPlainRecord(entry.manifest) ? entry.manifest : null
    // Drop built-in browser components, command-line internals, themes, and apps silently.
    if (isInternalOrDefault || (manifest && ('theme' in manifest || 'app' in manifest))) {
      continue
    }

    if (!isChromeExtensionId(id)) {
      continue
    }

    if (!manifest) {
      // Chromium omits cached manifests for unpacked extensions, so report them before dropping manifest-less rows.
      if (mode === 'import' && entry.location === CHROME_LOCATION_UNPACKED) {
        results.push({ kind: 'skipped', id, name: id, reason: onlyWebStoreReason() })
      }
      continue
    }

    const outsideStore = isOutsideWebStore(entry, manifest.update_url, Boolean(profileDir))
    if (mode !== 'import' && (outsideStore || manifest.manifest_version !== 3)) {
      continue
    }
    const rawName =
      typeof manifest.name === 'string' && manifest.name.trim()
        ? clampExtensionName(manifest.name)
        : id
    const name =
      profileDir && mode !== 'preview'
        ? ((await resolveLocalizedExtensionName(
            rawName,
            profileDir,
            entry.path,
            manifest.default_locale,
            signal
          )) ?? rawName)
        : rawName

    const skipReason = outsideStore
      ? onlyWebStoreReason()
      : manifest.manifest_version !== 3
        ? translateMain(
            'browser.import.extensions.manifestV2Unsupported',
            'Manifest V2 extensions are no longer supported'
          )
        : null
    results.push(
      skipReason === null
        ? { kind: 'installable', id, name }
        : { kind: 'skipped', id, name, reason: skipReason }
    )
  }

  return results
}
