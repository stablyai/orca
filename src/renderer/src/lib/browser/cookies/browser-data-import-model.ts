import type {
  BrowserDataImportCategoryResults,
  BrowserDataImportSelection,
  BrowserImportCategory
} from '../../../../../shared/browser/import/browser-data-import-types'

export type BrowserImportDestinationRoute =
  | { kind: 'local' }
  | { kind: 'ssh'; sshTargetId: string; hostLabel: string }
  | { kind: 'remote-runtime'; hostLabel: string; environmentId: string }

export type DetectedImportBrowser = {
  family: string
  label: string
  profiles: { name: string; directory: string; account?: string }[]
  selectedProfile: string
}

export type BrowserImportSourceOption = {
  key: string
  browserFamily: string
  browserLabel: string
  profileDirectory: string
  profileName: string
  account?: string
  /** The computer it was listed on, for a paired server's import from Settings. */
  machine?: 'client' | 'remote'
}

/** A started import: the source and sites a Retry repeats. */
export type BrowserImportRun = { source: BrowserImportSourceOption; sites: string[] | undefined }

const CHROMIUM_DATA_IMPORT_FAMILIES = new Set([
  'chrome',
  'chromium',
  'brave',
  'arc',
  'edge',
  'comet',
  'helium',
  'vivaldi'
])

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

export function supportsChromiumOnlyCategories(browserFamily: string): boolean {
  return CHROMIUM_DATA_IMPORT_FAMILIES.has(browserFamily)
}

export function buildBrowserImportSourceOptions(
  browsers: readonly DetectedImportBrowser[],
  machine?: BrowserImportSourceOption['machine']
): BrowserImportSourceOption[] {
  const options: BrowserImportSourceOption[] = []
  for (const browser of browsers) {
    const profiles =
      browser.profiles.length > 0
        ? browser.profiles
        : [{ name: browser.selectedProfile, directory: browser.selectedProfile }]
    for (const profile of profiles) {
      options.push({
        key: `${machine ?? ''}\0${browser.family}\0${profile.directory}`,
        browserFamily: browser.family,
        browserLabel: browser.label,
        profileDirectory: profile.directory,
        profileName: profile.name,
        ...(machine ? { machine } : {}),
        ...(profile.account ? { account: profile.account } : {})
      })
    }
  }
  return options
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
  if (targetAccount) {
    for (const browser of browsers) {
      let firstMatch: BrowserImportSourceOption | null = null
      for (const opt of options) {
        if (
          opt.browserFamily !== browser.family ||
          normalizeAccountEmail(opt.account) !== targetAccount
        ) {
          continue
        }
        if (opt.profileDirectory === browser.selectedProfile) {
          return opt
        }
        if (!firstMatch) {
          firstMatch = opt
        }
      }
      if (firstMatch) {
        return firstMatch
      }
    }
  }
  const first = browsers[0]
  if (first?.selectedProfile) {
    const preferred = options.find(
      (opt) => opt.browserFamily === first.family && opt.profileDirectory === first.selectedProfile
    )
    if (preferred) {
      return preferred
    }
  }
  return options[0] ?? null
}

export function effectiveImportCategories(
  selection: BrowserDataImportSelection,
  browserFamily: string | null,
  cookiesOnlyRemote = false
): BrowserDataImportSelection {
  if (cookiesOnlyRemote) {
    return {
      passwords: false,
      cookies: selection.cookies,
      history: false,
      extensions: false
    }
  }
  const supportsChromium = browserFamily ? supportsChromiumOnlyCategories(browserFamily) : false
  return {
    passwords: supportsChromium && selection.passwords,
    cookies: selection.cookies,
    history: selection.history,
    extensions: supportsChromium && selection.extensions
  }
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
