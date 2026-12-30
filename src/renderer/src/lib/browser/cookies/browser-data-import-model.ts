import { isFirefoxCustomProfileId } from '#shared/browser/import/firefox-profile-labels'
import type {
  BrowserDataImportCategoryResults,
  BrowserImportFile,
  BrowserImportFileKind,
  BrowserDataImportSelection,
  BrowserImportCategory,
  BrowserImportProfile
} from '../../../../../shared/browser/import/browser-data-import-types'

export type BrowserImportDestinationRoute =
  | { kind: 'local' }
  | { kind: 'ssh'; sshTargetId: string; hostLabel: string }
  | { kind: 'remote-runtime'; hostLabel: string; environmentId: string }

export type DetectedImportBrowser = {
  family: string
  label: string
  profiles: BrowserImportProfile[]
  selectedProfile: string
}

export type BrowserImportSourceOption = {
  key: string
  browserFamily: string
  browserLabel: string
  profileDirectory: string
  directoryLabel?: string
  profileName: string
  dropdownName?: string
  available: BrowserDataImportSelection
  account?: string
  duplicateName?: boolean
  /** The computer it was listed on, for a paired server's import from Settings. */
  machine?: 'client' | 'remote'
}

/** A started import: the source and sites a Retry repeats. */
export type BrowserImportRun = {
  categories: BrowserDataImportSelection
  source: BrowserImportSourceOption
  sites: string[] | undefined
  extensionIds: string[]
  files: Partial<Record<BrowserImportFileKind, BrowserImportFile>>
}

export type BrowserImportGroup = {
  family: string
  label: string
  profiles: BrowserImportSourceOption[]
}

export const NO_CATEGORIES: BrowserDataImportSelection = {
  passwords: false,
  cookies: false,
  history: false,
  extensions: false
}

export const BROWSER_IMPORT_CATEGORY_ORDER: readonly BrowserImportCategory[] = [
  'passwords',
  'cookies',
  'history',
  'extensions'
]

export const DEFAULT_BROWSER_IMPORT_SELECTION: BrowserDataImportSelection = {
  passwords: true,
  cookies: true,
  history: true,
  extensions: false
}

export const CHROMIUM_DATA_IMPORT_FAMILIES = new Set([
  'chrome',
  'chromium',
  'brave',
  'arc',
  'edge',
  'comet',
  'helium',
  'vivaldi'
])

const COOKIES_ONLY = { cookies: true, passwords: false, history: false, extensions: false }

export function buildBrowserImportGroups(
  browsers: readonly DetectedImportBrowser[],
  machine?: BrowserImportSourceOption['machine'],
  cookiesOnly = false
): BrowserImportGroup[] {
  const groups: BrowserImportGroup[] = []
  for (const browser of browsers) {
    const profiles =
      browser.profiles.length > 0
        ? browser.profiles
        : [{ name: browser.selectedProfile, directory: browser.selectedProfile }]
    const options: BrowserImportSourceOption[] = []
    const seen = new Map<string, BrowserImportSourceOption>()
    for (const profile of profiles) {
      if (cookiesOnly && profile.available?.cookies === false) {
        continue
      }
      // Firefox's picker labels already include the folder. Here it has its own column.
      const suffix = ` · ${profile.directory}`
      const label =
        browser.family === 'firefox' && profiles.length > 1 && profile.name.endsWith(suffix)
          ? profile.name.slice(0, -suffix.length)
          : profile.name || profile.directory
      const opaque = browser.family === 'firefox' && isFirefoxCustomProfileId(profile.directory)
      const directoryLabel = opaque ? profile.directoryLabel : profile.directory
      const name =
        directoryLabel || profiles.length === 1 ? label : `${options.length + 1}. ${label}`
      const duplicate = seen.get(name)
      if (duplicate) {
        duplicate.duplicateName = true
      }
      const option: BrowserImportSourceOption = {
        available: cookiesOnly ? COOKIES_ONLY : (profile.available ?? COOKIES_ONLY),
        key: `${machine ?? ''}\0${browser.family}\0${profile.directory}`,
        browserFamily: browser.family,
        browserLabel: browser.label,
        profileDirectory: profile.directory,
        directoryLabel,
        profileName: name,
        dropdownName: profile.name,
        duplicateName: Boolean(duplicate),
        ...(profile.account ? { account: profile.account } : {}),
        ...(machine ? { machine } : {})
      }
      seen.set(name, option)
      options.push(option)
    }
    if (options.length) {
      groups.push({ family: browser.family, label: browser.label, profiles: options })
    }
  }
  return groups
}

export function effectiveImportCategories(
  selection: BrowserDataImportSelection,
  available: BrowserDataImportSelection | undefined
): BrowserDataImportSelection {
  return {
    passwords: Boolean(available?.passwords && selection.passwords),
    cookies: Boolean(available?.cookies && selection.cookies),
    history: Boolean(available?.history && selection.history),
    extensions: Boolean(available?.extensions && selection.extensions)
  }
}

export function resolveActiveOrcaProfileAccountEmail(state: {
  orcaProfileAuthStatus: { cloud?: { email?: string | null } } | null
  activeOrcaProfileId: string | null
  orcaProfiles: readonly { id: string; cloud?: { email?: string | null } }[]
}): string | null {
  if (state.orcaProfileAuthStatus) {
    return state.orcaProfileAuthStatus.cloud?.email ?? null
  }
  return state.orcaProfiles.find((p) => p.id === state.activeOrcaProfileId)?.cloud?.email ?? null
}

function normalizeAccountEmail(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase()
  return trimmed ? trimmed : null
}

export function defaultBrowserImportSourceOption(
  browsers: readonly DetectedImportBrowser[],
  options: readonly BrowserImportSourceOption[],
  activeAccountEmail?: string | null
): BrowserImportSourceOption | null {
  const targetAccount = normalizeAccountEmail(activeAccountEmail)
  const matches = targetAccount
    ? options.filter((option) => normalizeAccountEmail(option.account) === targetAccount)
    : []
  const candidates = matches.length ? matches : options
  const first = candidates[0]
  if (!first) {
    return null
  }
  const preferred = browsers.find((b) => b.family === first.browserFamily)?.selectedProfile
  return (
    candidates.find(
      (option) =>
        option.browserFamily === first.browserFamily && option.profileDirectory === preferred
    ) ?? first
  )
}

export function failedCategoriesFromResults(
  results: BrowserDataImportCategoryResults | null
): BrowserDataImportSelection {
  return {
    passwords: results?.passwords?.status === 'error',
    cookies: results?.cookies?.status === 'error',
    history: results?.history?.status === 'error',
    extensions: results?.extensions?.status === 'error'
  }
}

export function hasAnyCategorySelected(selection: BrowserDataImportSelection): boolean {
  return selection.passwords || selection.cookies || selection.history || selection.extensions
}
