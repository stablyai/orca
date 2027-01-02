// Paired desktops can host pages without a local engine; present engine and desktop pages as one tab list.
import { BrowserError } from '../../browser/browser-error'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import type {
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '#shared/browser/runtime/runtime-browser-contracts'
import { browserUnavailableError } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  closeBrowserPageWithoutEngine,
  resolveClientPageToClose,
  retireRuntimeBrowserClientPage
} from '../../runtime/browser/client-pages/browser-client-page-close'
import { canPlacePairedPage } from '../../runtime/browser/client-pages/browser-client-page-opening'
import { openBrowserUrlOnClient } from '../../runtime/browser/client-pages/server-agent-tab-placement'
import { cloneBrowserClientPage } from '../../runtime/browser/client-pages/browser-client-page-clone'
import { createOrcadClientTab } from './orcad-client-page-create'
import {
  orcadBrowserProfileId,
  orcadProfileLabel,
  resolveTargetClientPage
} from './orcad-client-page-profiles'
import {
  BrowserClientPageQueries,
  type BrowserEngineTabs
} from '../../runtime/browser/client-pages/browser-client-page-queries'

import {
  findListedBrowserTab,
  readBrowserTabAnnotations
} from '../../runtime/browser/tabs/browser-tab-annotations'
import { isPlainRecord } from '#shared/validation/plain-record'

type Forward = (args: unknown[], name?: string) => unknown

const LOGICAL_TAB_QUERIES = [
  'browserTabList',
  'browserTabCurrent',
  'browserTabShow',
  'browserTabSwitch'
] as const

const dormantEngineTabs: BrowserEngineTabs = {
  list: async () => ({ tabs: [] }),
  current: async () => {
    throw new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
  },
  switchTo: async ({ page }) => {
    throw new BrowserError('browser_tab_not_found', `Browser page ${page} was not found`)
  }
}

export function orcadClientPageCommand<
  K extends
    | 'browserTabCreate'
    | 'browserOpenUrlOnClient'
    | 'browserTabProfileShow'
    | 'browserTabProfileClone'
>(
  host: RuntimeBrowserCommandHost,
  name: K,
  forward: Forward,
  engineAvailable: () => boolean,
  engineCanStream?: () => boolean,
  getEngineDefaultProfileId?: () => Promise<string | null>,
  engineDormant?: () => boolean
): RuntimeBrowserCommands[K] | undefined
export function orcadClientPageCommand(
  host: RuntimeBrowserCommandHost,
  name: string,
  forward: Forward,
  engineAvailable: () => boolean,
  engineCanStream?: () => boolean,
  getEngineDefaultProfileId?: () => Promise<string | null>,
  engineDormant?: () => boolean
): ((...args: never[]) => unknown) | undefined
export function orcadClientPageCommand(
  host: RuntimeBrowserCommandHost,
  name: string,
  forward: Forward,
  engineAvailable: () => boolean,
  engineCanStream: () => boolean = () => false,
  getEngineDefaultProfileId?: () => Promise<string | null>,
  engineDormant: () => boolean = () => false
): ((...args: never[]) => unknown) | undefined {
  const logicalTabs = (): BrowserClientPageQueries =>
    new BrowserClientPageQueries(
      host,
      orcadProfileLabel,
      engineDormant() ? dormantEngineTabs : engineAvailable() ? engineTabs(forward) : null
    )
  if (name === 'browserOwnListTabs') {
    // A teammate's own list never reaches the engine.
    return (...args: Parameters<RuntimeBrowserCommands['browserOwnListTabs']>) =>
      logicalTabs().browserOwnListTabs(args[0])
  }
  if (name === 'browserOpenUrlOnClient') {
    return (...args: Parameters<RuntimeBrowserCommands['browserOpenUrlOnClient']>) =>
      openBrowserUrlOnClient(host, args[0], args[1]?.signal)
  }
  if (name === 'browserTabCreate') {
    return (...args: Parameters<RuntimeBrowserCommands['browserTabCreate']>) =>
      createOrcadClientTab(
        host,
        args,
        forward,
        engineAvailable,
        engineCanStream,
        requireCreatedPage,
        getEngineDefaultProfileId
      )
  }
  if (name === 'browserScreencast') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserScreencast']>) => {
      const page = await resolveTargetClientPage(host, args[0] ?? {})
      if (page) {
        throw new BrowserError(
          'browser_error',
          'Client-hosted browser pages do not support server screencast.'
        )
      }
      return forward(args)
    }
  }
  if (name === 'browserTabClose') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabClose']>) => {
      const params = args[0] ?? {}
      // Logical indices/current selection may refer to desktop-hosted pages.
      const page = await resolveClientPageToClose(host, logicalTabs(), params)
      if (page) {
        return retireRuntimeBrowserClientPage(host, page)
      }
      return engineAvailable() && !engineDormant()
        ? forward(args)
        : closeBrowserPageWithoutEngine(
            host,
            params,
            canPlacePairedPage(host) || engineDormant()
              ? () =>
                  params.page
                    ? new BrowserError(
                        'browser_tab_not_found',
                        `Browser page ${params.page} was not found`
                      )
                    : new BrowserError('browser_no_tab', 'No browser tab open in this worktree')
              : browserUnavailableError
          )
    }
  }
  if (name === 'browserTabAnnotations') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabAnnotations']>) => {
      const { page, worktree } = args[0] ?? {}
      // The engine's active flags are global, so a worktree's current tab needs its own query.
      const tab = page
        ? findListedBrowserTab((await logicalTabs().browserTabList({ worktree })).tabs, page)
        : (await logicalTabs().browserTabCurrent({ worktree })).tab
      return readBrowserTabAnnotations(host, tab)
    }
  }
  if (name === 'browserTabProfileShow') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabProfileShow']>) => {
      const page = await resolveTargetClientPage(host, args[0])
      if (!page) {
        return forward(args)
      }
      const { tab } = await logicalTabs().browserTabShow({ ...args[0], page: page.browserPageId })
      return {
        browserPageId: tab.browserPageId,
        worktreeId: tab.worktreeId ?? null,
        profileId: tab.profileId ?? null,
        profileLabel: tab.profileLabel ?? null
      }
    }
  }
  if (name === 'browserTabProfileClone') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabProfileClone']>) => {
      const params = args[0]
      const source = await resolveTargetClientPage(host, params)
      if (!source) {
        return forward(args)
      }
      const profile = orcadProfileLabel(orcadBrowserProfileId(params.profileId))
      const created = await cloneBrowserClientPage(host, source, profile.id)
      return {
        browserPageId: created.browserPageId,
        sourceBrowserPageId: source.browserPageId,
        profileId: profile.id,
        profileLabel: profile.label
      }
    }
  }
  if (name === 'browserTabSetProfile') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabSetProfile']>) => {
      const page = await resolveTargetClientPage(host, args[0])
      if (!page) {
        return forward(args)
      }
      // Desktop pages here are always on the default profile, so the only valid switch is a no-op.
      const profile = orcadProfileLabel(orcadBrowserProfileId(args[0].profileId))
      return {
        browserPageId: page.browserPageId,
        profileId: profile.id,
        profileLabel: profile.label
      }
    }
  }
  const query = LOGICAL_TAB_QUERIES.find((candidate) => candidate === name)
  if (query) {
    return (...args: unknown[]) => {
      const hasClientPages = host.getRuntimeBrowserPageRegistry().everyPage().length > 0
      if (!hasClientPages && !engineDormant() && (engineAvailable() || !canPlacePairedPage(host))) {
        return forward(args)
      }
      return callTabQuery(logicalTabs(), query, args)
    }
  }
  return undefined
}

function requireCreatedPage(value: unknown): { browserPageId: string } {
  return requireTabResult(value, isTabSwitchResult)
}

function engineTabs(forward: Forward): BrowserEngineTabs {
  return {
    list: async (params) =>
      requireTabResult(await forward([params], 'browserTabList'), isTabListResult),
    current: async (params) =>
      requireTabResult(await forward([params], 'browserTabCurrent'), isTabShowResult),
    switchTo: async (params) =>
      requireTabResult(await forward([params], 'browserTabSwitch'), isTabSwitchResult)
  }
}

function requireTabResult<T>(value: unknown, guard: (candidate: unknown) => candidate is T): T {
  if (!guard(value)) {
    throw new BrowserError('browser_error', 'The browser engine returned an unreadable tab result.')
  }
  return value
}

function isTabListResult(value: unknown): value is BrowserTabListResult {
  return (
    isPlainRecord(value) &&
    Array.isArray(value.tabs) &&
    value.tabs.every(
      (tab: unknown) =>
        isPlainRecord(tab) &&
        typeof tab.browserPageId === 'string' &&
        typeof tab.active === 'boolean'
    )
  )
}

function isTabShowResult(value: unknown): value is BrowserTabShowResult {
  return (
    isPlainRecord(value) && isPlainRecord(value.tab) && typeof value.tab.browserPageId === 'string'
  )
}

function isTabSwitchResult(value: unknown): value is BrowserTabSwitchResult {
  return isPlainRecord(value) && typeof value.browserPageId === 'string'
}

function callTabQuery(
  queries: BrowserClientPageQueries,
  name: (typeof LOGICAL_TAB_QUERIES)[number],
  args: unknown[]
): unknown {
  const params: Record<string, unknown> = isPlainRecord(args[0]) ? args[0] : {}
  const worktree = typeof params.worktree === 'string' ? params.worktree : undefined
  const page = typeof params.page === 'string' ? params.page : undefined
  switch (name) {
    case 'browserTabList':
      return queries.browserTabList({ worktree })
    case 'browserTabCurrent':
      return queries.browserTabCurrent({ worktree })
    case 'browserTabShow':
      if (!page) {
        throw new BrowserError('invalid_argument', 'Missing required --page')
      }
      return queries.browserTabShow({ page, worktree })
    case 'browserTabSwitch':
      return queries.browserTabSwitch({
        worktree,
        page,
        index: typeof params.index === 'number' ? params.index : undefined,
        focus: typeof params.focus === 'boolean' ? params.focus : undefined
      })
  }
}
