import { BROWSER_FAMILY_LABELS } from '#shared/browser/browser-family-labels'
import { checkImportProfile, type InstalledImportRun } from './browser-import-run'
import { browserCookieImportFailure } from '#shared/browser/cookies/browser-cookie-import-failure-copy'
import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportRequest,
  BrowserDataImportResult,
  BrowserExtensionsImportCategoryResult
} from '#shared/browser/import/browser-data-import-types'
import { translateMain as t } from '../../i18n/main-i18n'
import type { importBrowserExtensionsFromProfile } from './browser-extensions-import'
import type { ExtensionsImportOptions } from './browser-extensions-staged-install'
import type { EncryptionKeyResult } from '../cookies/sources/chromium-encryption-key-contract'
import {
  isTeamBrowserCookieImportBlocked,
  isTeamBrowserPasswordImportBlocked
} from '../browser-team-policy'
import { browserSessionRegistry } from '../sessions/profiles/browser-session-registry'
import { selectBrowserProfile } from '../cookies/sources/browser-cookie-detection'
import { detectInstalledBrowserByFamily } from '../cookies/sources/installed-browser-detection'
import { isSafeBrowserProfileDirectory } from '../cookies/sources/browser-cookie-source-profiles'
import {
  blockedCookiesCategoryResult,
  blockedPasswordsCategoryResult,
  importCookiesCategory,
  importHistoryCategory,
  importPasswordsCategory
} from './browser-data-import-categories'

const inFlightImports = new Set<string>()

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

async function runIsolated<T>(fn: () => Promise<T>, onError: (error: string) => T): Promise<T> {
  try {
    return await fn()
  } catch (error) {
    return onError(errorMessage(error))
  }
}

function importExtensionsCategory(
  browser: Parameters<typeof importBrowserExtensionsFromProfile>[0],
  profileId: string,
  options: ExtensionsImportOptions
): Promise<BrowserExtensionsImportCategoryResult> {
  return runIsolated<BrowserExtensionsImportCategoryResult>(
    async () => {
      const { importBrowserExtensionsFromProfile } = await import('./browser-extensions-import')
      return importBrowserExtensionsFromProfile(browser, profileId, options)
    },
    (error) => ({
      status: 'error',
      installedCount: 0,
      alreadyInstalledCount: 0,
      installedNames: [],
      skippedItems: [],
      error
    })
  )
}

function isInvalidFolderRequest(request: BrowserDataImportRequest): boolean {
  const { passwords, cookies } = request.categories
  return (
    request.browserFamily === 'folder' &&
    Boolean(passwords || cookies || request.sshTargetId || request.sites)
  )
}

async function importFolderData(
  request: BrowserDataImportRequest,
  extensionOptions: ExtensionsImportOptions
): Promise<BrowserDataImportResult> {
  const { history, extensions } = request.categories
  const { preparedImportFolder } = await import('./browser-import-folder')
  const source = preparedImportFolder(
    extensionOptions.renderer,
    request.profileId,
    request.browserProfile
  )
  if (
    !source ||
    (history && !source.history?.entries.length) ||
    (extensions && !source.extensions.length)
  ) {
    return {
      ok: false,
      reasonCode: 'importSourceExpired',
      reason: t('browser.import.folder.expired', 'Choose the profile folder again to continue.')
    }
  }
  if (extensionOptions.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  const categories: BrowserDataImportCategoryResults = {}
  if (history && source.history) {
    categories.history = {
      status: 'success',
      importedCount: source.history.entries.length,
      skippedCount: source.history.skippedCount,
      entries: source.history.entries
    }
  }
  if (extensions) {
    categories.extensions = await importExtensionsCategory(
      { family: 'folder', label: source.name, extensions: source.extensions },
      request.profileId,
      extensionOptions
    )
  }
  return { ok: true, browserFamily: 'folder', browserLabel: source.name, categories }
}

async function resolveImportBrowser(
  request: BrowserDataImportRequest,
  run: InstalledImportRun | undefined,
  runCookies: boolean | undefined
) {
  const pinned = run?.browser
  if (!pinned) {
    return detectInstalledBrowserByFamily(request.browserFamily, {
      requireCookies: false,
      profileDirectory: request.browserProfile
    })
  }
  // Chromium can move Cookies into Network while the approval is open.
  if (runCookies && pinned.rootPath) {
    return (await selectBrowserProfile(pinned, pinned.selectedProfile)) ?? pinned
  }
  return pinned
}

type BrowserDataImportDeps = {
  renderer: Electron.WebContents
  isRegisteredSshTarget: (targetId: string) => Promise<boolean>
  run?: InstalledImportRun
  signal?: AbortSignal
}

/** What a request asks for, once the team's policy has removed what it forbids. */
type AllowedImport = {
  request: BrowserDataImportRequest
  runPasswords: boolean | undefined
  runCookies: boolean | undefined
  history: boolean | undefined
  extensions: boolean | undefined
  extensionOptions: ExtensionsImportOptions
  /** Holds the blocked categories' results from the start; the others are added as they finish. */
  categories: BrowserDataImportCategoryResults
}

type InstalledBrowser = NonNullable<Awaited<ReturnType<typeof resolveImportBrowser>>>

export async function importBrowserDataFromBrowser(
  request: BrowserDataImportRequest,
  deps: BrowserDataImportDeps
): Promise<BrowserDataImportResult> {
  const plan = admitImport(request, deps)
  if ('ok' in plan) {
    return plan
  }

  const flightKey = `${request.profileId}:${request.sshTargetId ?? 'local'}`
  if (inFlightImports.has(flightKey)) {
    return { ok: false, reason: 'Another browser import is already running for this session.' }
  }
  inFlightImports.add(flightKey)

  try {
    if (request.browserFamily === 'file') {
      const { importSelectedFile } = await import('./browser-import-file')
      return await importSelectedFile(deps.renderer, request, deps.signal)
    }
    if (request.browserFamily === 'folder') {
      return await importFolderData(request, plan.extensionOptions)
    }

    let browser = await resolveImportBrowser(request, deps.run, plan.runCookies)
    if (!browser) {
      return { ok: false, reason: 'Browser not found on this system.' }
    }
    if (browser.privacyDenied) {
      return browserCookieImportFailure('macFullDiskAccess', { browser: browser.label })
    }
    if (request.browserProfile && request.browserProfile !== browser.selectedProfile) {
      const reselected = await selectBrowserProfile(browser, request.browserProfile, {
        requireCookies: false
      })
      if (!reselected) {
        return { ok: false, reason: `Profile "${request.browserProfile}" was not found.` }
      }
      browser = reselected
    }

    if (deps.run) {
      const failure = await checkImportProfile(deps.run, browser)
      if (failure) {
        return failure
      }
    }

    if (deps.signal?.aborted) {
      return { ok: false, reason: 'Import was canceled.' }
    }

    const profileLabel =
      browser.profiles.find((entry) => entry.directory === browser.selectedProfile)?.name ??
      browser.selectedProfile
    await Promise.all(startCategoryImports(plan, browser, deps))
    return {
      ok: true,
      browserFamily: browser.family,
      browserLabel: browser.label,
      profileLabel,
      categories: plan.categories
    }
  } finally {
    inFlightImports.delete(flightKey)
  }
}

/** The allowed import, or the answer when it is refused or the team's policy leaves nothing to do. */
function admitImport(
  request: BrowserDataImportRequest,
  deps: BrowserDataImportDeps
): AllowedImport | BrowserDataImportResult {
  const { passwords, cookies, history, extensions } = request.categories
  const extensionOptions = {
    renderer: deps.renderer,
    signal: deps.signal,
    runId: request.runId,
    extensionIds: request.extensionIds
  }
  if (!passwords && !cookies && !history && !extensions) {
    return { ok: false, reason: 'Select at least one data category to import.' }
  }
  if (request.browserProfile && !isSafeBrowserProfileDirectory(request.browserProfile)) {
    return { ok: false, reason: 'Invalid browser profile name.' }
  }
  if (!browserSessionRegistry.getProfile(request.profileId)) {
    return { ok: false, reason: 'Session profile not found.' }
  }
  if (deps.signal?.aborted) {
    return { ok: false, reason: 'Import was canceled.' }
  }
  if (isInvalidFolderRequest(request)) {
    return { ok: false, reason: 'Invalid browser folder import.' }
  }

  const categories: BrowserDataImportCategoryResults = {}
  const passwordsBlocked = passwords && isTeamBrowserPasswordImportBlocked()
  const cookiesBlocked = cookies && isTeamBrowserCookieImportBlocked()
  if (passwordsBlocked) {
    categories.passwords = blockedPasswordsCategoryResult()
  }
  if (cookiesBlocked) {
    categories.cookies = blockedCookiesCategoryResult()
  }
  const runPasswords = passwords && !passwordsBlocked
  const runCookies = cookies && !cookiesBlocked
  if (!runPasswords && !runCookies && !history && !extensions) {
    return {
      ok: true,
      browserFamily: request.browserFamily,
      browserLabel: requestedBrowserLabel(request),
      ...(request.browserProfile ? { profileLabel: request.browserProfile } : {}),
      categories
    }
  }
  return { request, runPasswords, runCookies, history, extensions, extensionOptions, categories }
}

function requestedBrowserLabel(request: BrowserDataImportRequest): string {
  return request.browserFamily !== 'manual' &&
    Object.hasOwn(BROWSER_FAMILY_LABELS, request.browserFamily)
    ? BROWSER_FAMILY_LABELS[request.browserFamily]
    : request.browserFamily
}

/** Passwords and cookies run in turn, history and extensions beside them. */
function startCategoryImports(
  plan: AllowedImport,
  browser: InstalledBrowser,
  deps: BrowserDataImportDeps
): Promise<void>[] {
  const { request, categories } = plan
  const passwordsAndCookies = importPasswordsThenCookies(plan, browser, deps)
  const historyTask = plan.history
    ? runIsolated(
        () => importHistoryCategory(browser, deps.renderer.id, deps.signal),
        (error) => ({ status: 'error' as const, importedCount: 0, skippedCount: 0, error })
      ).then((result) => {
        categories.history = result
      })
    : Promise.resolve()
  const extensionsTask = plan.extensions
    ? importExtensionsCategory(browser, request.profileId, {
        ...plan.extensionOptions,
        waitBeforePrompt: passwordsAndCookies
      }).then((result) => {
        categories.extensions = result
      })
    : Promise.resolve()
  return [passwordsAndCookies, historyTask, extensionsTask]
}

async function importPasswordsThenCookies(
  { request, runPasswords, runCookies, categories }: AllowedImport,
  browser: InstalledBrowser,
  deps: BrowserDataImportDeps
): Promise<void> {
  const getSharedKey = sharedKeyLookup(browser)
  if (runPasswords) {
    categories.passwords = await runIsolated(
      () => importPasswordsCategory(browser, request.profileId, getSharedKey, deps.signal),
      (error) => ({
        status: 'error',
        imported: 0,
        duplicates: 0,
        conflicts: 0,
        invalid: 0,
        undecryptable: 0,
        error
      })
    )
  }
  if (runCookies) {
    categories.cookies = await runIsolated(
      () =>
        importCookiesCategory(
          browser,
          request.profileId,
          request.sshTargetId,
          deps.isRegisteredSshTarget,
          getSharedKey,
          deps.signal,
          request.sites
        ),
      (error) => ({ status: 'error', importedCookies: 0, skippedCookies: 0, error })
    )
  }
}

/** One OS keychain lookup for passwords and cookies, so macOS only prompts once. */
function sharedKeyLookup(
  browser: InstalledBrowser
): (() => Promise<EncryptionKeyResult | null>) | undefined {
  let lookup: Promise<EncryptionKeyResult | null> | null = null
  return browser.keychainService && browser.keychainAccount
    ? () =>
        (lookup ??= import('../cookies/sources/browser-cookie-key').then(({ getEncryptionKey }) =>
          getEncryptionKey(browser.keychainService!, browser.keychainAccount!, browser)
        ))
    : undefined
}
