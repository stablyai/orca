import { isPlainRecord } from '#shared/validation/plain-record'
import type { BrowserImportPreview } from '#shared/browser/import/browser-data-import-types'
import {
  isTeamBrowserExtensionsBlocked,
  isTeamBrowserPasswordImportBlocked,
  isTeamBrowserCookieImportBlocked
} from '../browser-team-policy'
import {
  countProfilePasswordsInWorker,
  countCookieImportSourceSitesInWorker
} from '../cookies/sources/source-sites/browser-cookie-source-sites-client'
import { selectBrowserProfile } from '../cookies/sources/browser-cookie-detection'
import { isSafeBrowserProfileDirectory } from '../cookies/sources/browser-cookie-source-profiles'
import { detectInstalledBrowserByFamily } from '../cookies/sources/installed-browser-detection'
import { isBrowserExtensionSupportEnabled } from '../extensions/browser-extension-support'
import {
  classifyChromiumProfileExtensions,
  findSourceProfileDirectory,
  readExtensionSettingsMap,
  resolveLocalizedExtensionName
} from './browser-extensions-discovery'
import { countBrowserHistory } from './browser-history-import'

type NameSource = {
  id: string
  name: string
  extensionPath?: string
  locale?: string
}

type ExtensionLabels = {
  family: string
  directory: string
  profilePath: string
  sources?: NameSource[]
}

// Keep one small set of label lookups per document. Never retain the parsed preferences.
const labels = new WeakMap<Electron.WebFrameMain, ExtensionLabels>()
const MAX_LABEL_CHARS = 64 * 1024

function collectNameSources(
  extensions: { id: string; name: string }[],
  settings: Record<string, Record<string, unknown>>
): NameSource[] | undefined {
  const sources: NameSource[] = []
  let chars = 0
  for (const { id, name } of extensions) {
    if (!name.startsWith('__MSG_')) {
      continue
    }
    const { path, manifest } = settings[id]
    const extensionPath = typeof path === 'string' ? path : undefined
    const locale =
      isPlainRecord(manifest) && typeof manifest.default_locale === 'string'
        ? manifest.default_locale
        : undefined
    chars += id.length + name.length + (extensionPath?.length ?? 0) + (locale?.length ?? 0)
    if (chars > MAX_LABEL_CHARS) {
      return undefined
    }
    sources.push({ id, name, extensionPath, locale })
  }
  return sources.length ? sources : undefined
}

async function loadExtensionLabels(
  profilePath: string,
  sources: NameSource[],
  signal?: AbortSignal
) {
  const extensions: { id: string; name: string }[] = []
  if (!isBrowserExtensionSupportEnabled() || isTeamBrowserExtensionsBlocked()) {
    return extensions
  }
  let current: Awaited<ReturnType<typeof readExtensionSettingsMap>> | undefined
  for (const { id, name, extensionPath, locale } of sources) {
    signal?.throwIfAborted()
    let label = await resolveLocalizedExtensionName(
      name,
      profilePath,
      extensionPath,
      locale,
      signal
    )
    signal?.throwIfAborted()
    if (label === undefined) {
      // An update can remove the original version directory while the checklist is open.
      if (current === undefined) {
        current = await readExtensionSettingsMap(profilePath)
      }
      const entry = current?.[id]
      if (entry && entry.path !== extensionPath) {
        const [updated] = await classifyChromiumProfileExtensions(
          { [id]: entry },
          profilePath,
          'extensionNames',
          signal
        )
        label = updated?.name
      }
    }
    extensions.push({ id, name: label ?? name })
  }
  return extensions
}

async function extensionChoices(
  path: string | null,
  mode: 'preview' | 'extensionNames',
  signal?: AbortSignal,
  pending?: ExtensionLabels
) {
  if (!path || !isBrowserExtensionSupportEnabled() || isTeamBrowserExtensionsBlocked()) {
    return []
  }
  const settings = await readExtensionSettingsMap(path)
  if (!settings) {
    return undefined
  }
  const items = await classifyChromiumProfileExtensions(settings, path, mode, signal)
  const extensions = items
    .filter((item) => item.kind === 'installable')
    .map(({ id, name }) => ({ id, name }))
  if (pending) {
    pending.sources = collectNameSources(extensions, settings)
  }
  return extensions
}

export async function previewImportBrowser(
  family: string,
  directory: string,
  owner: Electron.WebContents,
  mode: 'preview' | 'extensionNames' = 'preview',
  signal?: AbortSignal
): Promise<BrowserImportPreview> {
  if (signal?.aborted || !isSafeBrowserProfileDirectory(directory)) {
    return {}
  }
  const frame = owner.mainFrame
  const previous = labels.get(frame)
  labels.delete(frame)
  if (
    mode === 'extensionNames' &&
    previous?.sources &&
    previous.family === family &&
    previous.directory === directory
  ) {
    return { extensions: await loadExtensionLabels(previous.profilePath, previous.sources, signal) }
  }
  const browser = await detectInstalledBrowserByFamily(family, {
    requireCookies: false,
    profileDirectory: directory,
    allowProfileFallback: false
  })
  signal?.throwIfAborted()
  const available = browser?.profiles.find((profile) => profile.directory === directory)?.available
  if (!browser || browser.privacyDenied || !available) {
    return {}
  }
  const selected =
    browser.selectedProfile === directory
      ? browser
      : await selectBrowserProfile(browser, directory, { requireCookies: false })
  if (!selected || signal?.aborted) {
    return {}
  }
  const path = await findSourceProfileDirectory(selected)
  signal?.throwIfAborted()
  if (mode === 'extensionNames') {
    return {
      extensions: available.extensions ? await extensionChoices(path, mode, signal) : undefined
    }
  }
  const pending =
    available.extensions && path ? { family, directory, profilePath: path } : undefined
  if (pending) {
    labels.set(frame, pending)
  }
  const [historyCount, extensions, passwordCount, siteCount] = await Promise.all([
    available.history ? countBrowserHistory(selected, owner.id).catch(() => undefined) : undefined,
    available.extensions
      ? extensionChoices(path, mode, signal, pending).catch(() => undefined)
      : undefined,
    available.passwords && path && !isTeamBrowserPasswordImportBlocked()
      ? countProfilePasswordsInWorker(path, signal).catch(() => undefined)
      : undefined,
    available.cookies && !isTeamBrowserCookieImportBlocked()
      ? countCookieImportSourceSitesInWorker(selected, signal).catch(() => undefined)
      : undefined
  ])
  if (signal?.aborted) {
    if (pending && labels.get(frame) === pending) {
      labels.delete(frame)
    }
    return {}
  }
  const needsExtensionNames = extensions?.some(({ name }) => name.startsWith('__MSG_'))
  return {
    historyCount,
    extensions,
    passwordCount,
    siteCount,
    ...(needsExtensionNames ? { needsExtensionNames } : {})
  }
}
