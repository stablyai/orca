import { BROWSER_FAMILY_LABELS } from '../../shared/browser/browser-family-labels'
import type { BrowserCookieRefreshSource } from '../../shared/browser/cookies/browser-cookie-refresh'
import type {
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
  const width = Math.max(...result.browsers.map((b) => b.label.length)) + 3
  return result.browsers
    .map((browser) => {
      const profiles = browser.profiles
        .map((p) => (p.name === p.directory ? p.name : `${p.name} (${p.directory})`))
        .join(', ')
      return `${browser.label.padEnd(width)}${profiles}`
    })
    .join('\n')
}

function sourceLabel(browserFamily: string, profileName: string | undefined): string {
  const family = BROWSER_FAMILY_LABELS[browserFamily] ?? browserFamily
  return profileName ? `${family} (${profileName})` : family
}

function cookieCount(count: number): string {
  return `${count} ${count === 1 ? 'cookie' : 'cookies'}`
}

function concurrentChangeNote(count: number): string {
  return `Skipped ${cookieCount(count)} because site data changed in Orca during import.`
}

function partitionSkipNote(count: number): string {
  return `Skipped ${cookieCount(count)} because of unreadable site partitions.`
}

export function formatCookieRefreshOutput(
  result: Extract<BrowserProfileImportFromBrowserResult, { ok: true }>,
  source: Pick<BrowserCookieRefreshSource, 'browserFamily' | 'profileName'> | null
): string {
  const { refresh, writeRejectedCookies, warning, partitionSkippedCookies } = result.summary
  const refreshed = refresh?.refreshedSites ?? []
  const kept = refresh?.keptChangedSites ?? []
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
  if (result.summary.concurrentChangeSkippedCookies) {
    lines.push(concurrentChangeNote(result.summary.concurrentChangeSkippedCookies))
  }
  if (writeRejectedCookies) {
    lines.push(`Chromium rejected ${cookieCount(writeRejectedCookies)}.`)
  }
  if (warning?.code === 'cookies-undecryptable') {
    const failed = warning.failedCookies + (warning.otherFailedCookies ?? 0)
    lines.push(`Could not decrypt ${cookieCount(failed)} from the source browser.`)
  }
  if (partitionSkippedCookies) {
    lines.push(partitionSkipNote(partitionSkippedCookies))
  }
  return lines.length > 0 ? lines.join('\n') : 'Already up to date'
}

export const BROWSER_COOKIE_IMPORT_HANDLERS: Record<string, CommandHandler> = {
  'cookie sources': async ({ client, json }) => {
    const result = await client.call<BrowserDetectProfilesResult>('browser.profileDetectBrowsers')
    printResult(result, json, formatCookieSources)
  },
  'cookie import': async ({ flags, client, cwd, json }) => {
    const browserFamily = getRequiredStringFlag(flags, 'from')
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
      supportsPartitionSkippedCookies: true,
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
      const sites = summary.domains.length > 0 ? summary.domains : domains
      const imported = `Imported ${cookieCount(summary.importedCookies)} for ${sites.join(', ')}`
      const lines = [imported]
      if (summary.concurrentChangeSkippedCookies) {
        lines.push(concurrentChangeNote(summary.concurrentChangeSkippedCookies))
      }
      if (summary.partitionSkippedCookies) {
        lines.push(partitionSkipNote(summary.partitionSkippedCookies))
      }
      return lines.join('\n')
    })
  },
  'cookie refresh': async ({ flags, client, cwd, json }) => {
    const includeChanged = flags.get('include-changed') === true
    const { profileId, browserPageId } = await resolveCookieProfileTarget(flags, cwd, client)
    const {
      result: { source }
    } = await client.call<{ source: BrowserCookieRefreshSource | null }>(
      'browser.profileCookieRefreshSource',
      { profileId }
    )
    if (!source) {
      throw new RuntimeClientError(
        'runtime_error',
        'There is no browser import to refresh for this profile.'
      )
    }
    if (!source.recordRevision) {
      throw new RuntimeClientError(
        'runtime_error',
        'Update Orca on this server to refresh imported cookies.'
      )
    }
    const result = await client.call<BrowserProfileImportFromBrowserResult>(
      'browser.profileRefreshCookies',
      {
        profileId,
        recordRevision: source.recordRevision,
        ...(browserPageId ? { browserPageId } : {}),
        ...(includeChanged ? { includeChanged: true } : {})
      },
      { timeoutMs: COOKIE_APPROVAL_TIMEOUT_MS }
    )
    if (!result.result.ok) {
      throw new RuntimeClientError('runtime_error', result.result.reason)
    }
    const okResult = result.result
    printResult(result, json, () => formatCookieRefreshOutput(okResult, source))
  }
}
