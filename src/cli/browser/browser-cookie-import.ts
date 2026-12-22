import {
  BROWSER_FAMILY_LABELS,
  resolveBrowserFamilyInput
} from '../../shared/browser/browser-family-labels'
import type { BrowserCookieRefreshSource } from '../../shared/browser/cookies/browser-cookie-refresh'
import type {
  BrowserDetectedInfo,
  BrowserDetectProfilesResult,
  BrowserProfileImportFromBrowserResult,
  BrowserTabCurrentResult,
  BrowserTabProfileShowResult
} from '../../shared/browser/runtime/runtime-browser-contracts'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  getPresentNonBlankRepeatedStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { printResult } from '../output/command-result-output'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { normalizeBrowserPageReference } from '../tab-reference/copied-tab-reference'
import { getBrowserCommandTarget, getScopedBrowserWorktreeSelector } from './browser-command-target'

const COOKIE_APPROVAL_TIMEOUT_MS = 155_000
// Mirrors MAX_AGENT_COOKIE_IMPORT_SITES without pulling tldts into the packaged CLI runtime closure.
const MAX_AGENT_COOKIE_IMPORT_SITES = 10

async function resolveCookieProfileTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<{ profileId: string; browserPageId?: string }> {
  const explicitProfile = getPresentStringFlag(flags, 'profile')
  const explicitPage = getPresentStringFlag(flags, 'page')
  if (explicitProfile) {
    return {
      profileId: explicitProfile,
      ...(explicitPage ? { browserPageId: normalizeBrowserPageReference(explicitPage) } : {})
    }
  }
  if (!explicitPage) {
    const worktree = await getScopedBrowserWorktreeSelector(flags, cwd, client)
    const current = await client.call<BrowserTabCurrentResult>('browser.tabCurrent', { worktree })
    return {
      profileId: current.result.tab.profileId ?? 'default',
      browserPageId: current.result.tab.browserPageId
    }
  }
  const target = await getBrowserCommandTarget(flags, cwd, client)
  const shown = await client.call<BrowserTabProfileShowResult>('browser.tabProfileShow', target)
  return {
    profileId: shown.result.profileId ?? 'default',
    browserPageId: shown.result.browserPageId
  }
}

export function formatCookieSources(result: BrowserDetectProfilesResult): string {
  if (result.browsers.length === 0) {
    return 'No browsers detected'
  }
  // --from accepts the family id; show it in parentheses to match the profile directory column.
  const formatBrowser = (browser: BrowserDetectedInfo): string =>
    browser.label === browser.family ? browser.label : `${browser.label} (${browser.family})`
  const width = Math.max(...result.browsers.map((b) => formatBrowser(b).length)) + 3
  return result.browsers
    .map((browser) => {
      const profiles = browser.profiles
        .map(({ name, directory }) =>
          name === directory ||
          (browser.family === 'firefox' &&
            name.replace(/^\d+\. /u, '').startsWith(`${directory} · `))
            ? name
            : `${name} (${directory})`
        )
        .join(', ')
      const heading = formatBrowser(browser)
      return profiles ? `${heading.padEnd(width)}${profiles}` : heading
    })
    .join('\n')
}

function sourceLabel(browserFamily: string, profileName: string | undefined): string {
  const family = BROWSER_FAMILY_LABELS[browserFamily] ?? browserFamily
  return profileName ? `${family} (${profileName})` : family
}

export function formatCookieRefreshOutput(
  result: Extract<BrowserProfileImportFromBrowserResult, { ok: true }>,
  source: Pick<BrowserCookieRefreshSource, 'browserFamily' | 'profileName'> | null
): string {
  const refreshed = result.summary.refresh?.refreshedSites ?? []
  const kept = result.summary.refresh?.keptChangedSites ?? []
  const lines: string[] = []
  if (refreshed.length > 0) {
    const from = source ? ` from ${sourceLabel(source.browserFamily, source.profileName)}` : ''
    lines.push(`Refreshed ${refreshed.length} ${refreshed.length === 1 ? 'site' : 'sites'}${from}`)
  }
  if (kept.length > 0) {
    lines.push(
      `Kept ${kept.length} ${kept.length === 1 ? 'site' : 'sites'} that changed in Orca: ${kept.join(', ')}`
    )
    lines.push('  (run with --include-changed to refresh them too)')
  }
  return lines.length > 0 ? lines.join('\n') : 'Already up to date'
}

export const BROWSER_COOKIE_IMPORT_HANDLERS: Record<string, CommandHandler> = {
  'cookie sources': async ({ client, json }) => {
    const result = await client.call<BrowserDetectProfilesResult>('browser.profileDetectBrowsers')
    printResult(result, json, formatCookieSources)
  },
  'cookie import': async ({ flags, client, cwd, json }) => {
    const browserFamily = resolveBrowserFamilyInput(getRequiredStringFlag(flags, 'from'))
    if (!browserFamily) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --from')
    }
    const browserProfile = getPresentStringFlag(flags, 'browser-profile')
    const domains = getPresentNonBlankRepeatedStringFlag(flags, 'domain')
    if (domains.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        `Pass at least one --domain (up to ${MAX_AGENT_COOKIE_IMPORT_SITES} sites) to import cookies.`
      )
    }
    if (domains.length > MAX_AGENT_COOKIE_IMPORT_SITES) {
      throw new RuntimeClientError(
        'invalid_argument',
        `You can import at most ${MAX_AGENT_COOKIE_IMPORT_SITES} sites at once.`
      )
    }
    const { profileId, browserPageId } = await resolveCookieProfileTarget(flags, cwd, client)
    const params: Record<string, unknown> = {
      profileId,
      browserFamily,
      ...(browserProfile ? { browserProfile } : {}),
      sites: domains,
      ...(browserPageId ? { browserPageId } : {})
    }
    const result = await client.call<BrowserProfileImportFromBrowserResult>(
      'browser.profileImportSitesFromBrowser',
      params,
      { timeoutMs: COOKIE_APPROVAL_TIMEOUT_MS }
    )
    if (!result.result.ok) {
      throw new RuntimeClientError('runtime_error', result.result.reason)
    }
    const { summary } = result.result
    printResult(result, json, () => {
      const noun = summary.importedCookies === 1 ? 'cookie' : 'cookies'
      const sites = summary.domains.length > 0 ? summary.domains : domains
      return `Imported ${summary.importedCookies} ${noun} for ${sites.join(', ')}`
    })
  },
  'cookie refresh': async ({ flags, client, cwd, json }) => {
    const includeChanged = flags.get('include-changed') === true
    const { profileId, browserPageId } = await resolveCookieProfileTarget(flags, cwd, client)
    const sourceResp = await client
      .call<{ source: BrowserCookieRefreshSource | null }>('browser.profileCookieRefreshSource', {
        profileId
      })
      .catch(() => null)
    const result = await client.call<BrowserProfileImportFromBrowserResult>(
      'browser.profileRefreshCookies',
      {
        profileId,
        ...(browserPageId ? { browserPageId } : {}),
        ...(includeChanged ? { includeChanged: true } : {})
      },
      { timeoutMs: COOKIE_APPROVAL_TIMEOUT_MS }
    )
    if (!result.result.ok) {
      throw new RuntimeClientError('runtime_error', result.result.reason)
    }
    const okResult = result.result
    printResult(result, json, () =>
      formatCookieRefreshOutput(okResult, sourceResp?.result.source ?? null)
    )
  }
}
