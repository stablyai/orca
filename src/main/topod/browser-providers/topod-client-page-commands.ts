// Paired desktops can host pages without a local engine; present engine and desktop pages as one tab list.
import { BrowserError } from '../../browser/browser-error'
import type { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import type { RuntimeBrowserCommandHost } from '../../runtime/browser/commands/browser-command-contracts'
import type {
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '../../../shared/browser/runtime/runtime-browser-contracts'
import { browserUnavailableError } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  closeBrowserPageWithoutEngine,
  resolveClientPageToClose,
  retireRuntimeBrowserClientPage
} from '../../runtime/browser/client-pages/browser-client-page-close'
<<<<<<< HEAD:src/main/topod/browser-providers/topod-client-page-commands.ts
import {
  canPlacePairedPage,
  createBrowserClientPage,
  createBrowserPageOnPairedHost,
  DEFAULT_BROWSER_PROFILE_ID,
  hasPairedPageHost
} from '../../runtime/browser/client-pages/browser-client-page-opening'
import {
  openBrowserUrlOnClient,
  opensOnPairedDesktop,
  pairedDesktopTabMismatch
} from '../../runtime/browser/client-pages/server-agent-tab-placement'
import { hiddenEngineTabRefusal } from './topod-hidden-engine-refusal'
=======
import { canPlacePairedPage } from '../../runtime/browser/client-pages/browser-client-page-opening'
import { openBrowserUrlOnClient } from '../../runtime/browser/client-pages/server-agent-tab-placement'
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/orcad/browser-providers/orcad-client-page-commands.ts
import { cloneBrowserClientPage } from '../../runtime/browser/client-pages/browser-client-page-clone'
import { createOrcadClientTab } from './orcad-client-page-create'
import {
  topodBrowserProfileId,
  topodProfileLabel,
  resolveTargetClientPage
} from './topod-client-page-profiles'
import {
  BrowserClientPageQueries,
  type BrowserEngineTabs
} from '../../runtime/browser/client-pages/browser-client-page-queries'

import {
  findListedBrowserTab,
  readBrowserTabAnnotations
} from '../../runtime/browser/tabs/browser-tab-annotations'

type Forward = (args: unknown[], name?: string) => unknown

const LOGICAL_TAB_QUERIES = [
  'browserTabList',
  'browserTabCurrent',
  'browserTabShow',
  'browserTabSwitch'
] as const

export function topodClientPageCommand<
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
  engineCanStream?: () => boolean
): RuntimeBrowserCommands[K] | undefined
export function topodClientPageCommand(
  host: RuntimeBrowserCommandHost,
  name: string,
  forward: Forward,
  engineAvailable: () => boolean,
  engineCanStream?: () => boolean
): ((...args: never[]) => unknown) | undefined
export function topodClientPageCommand(
  host: RuntimeBrowserCommandHost,
  name: string,
  forward: Forward,
  engineAvailable: () => boolean,
  engineCanStream: () => boolean = () => false
): ((...args: never[]) => unknown) | undefined {
  const logicalTabs = (): BrowserClientPageQueries =>
    new BrowserClientPageQueries(
      host,
      topodProfileLabel,
      engineAvailable() ? engineTabs(forward) : null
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
        requireCreatedPage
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
      return engineAvailable()
        ? forward(args)
        : closeBrowserPageWithoutEngine(
            host,
            params,
            canPlacePairedPage(host)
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
      const profile = topodProfileLabel(topodBrowserProfileId(params.profileId))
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
      const profile = topodProfileLabel(topodBrowserProfileId(args[0].profileId))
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
      if (!hasClientPages && (engineAvailable() || !canPlacePairedPage(host))) {
        return forward(args)
      }
      return callTabQuery(logicalTabs(), query, args)
    }
  }
  return undefined
}

<<<<<<< HEAD:src/main/topod/browser-providers/topod-client-page-commands.ts
function createTab(
  host: RuntimeBrowserCommandHost,
  [params, caller]: Parameters<RuntimeBrowserCommands['browserTabCreate']>,
  forward: Forward,
  engineAvailable: () => boolean
): unknown {
  if (params?.placement?.kind === 'client') {
    const placement = params.placement
    return (async () => {
      const worktree = params.worktree
        ? await host.resolveBrowserWorkspace(params.worktree)
        : undefined
      return createBrowserClientPage(
        host,
        { ...params, placement },
        { worktree, browserProfileId: topodBrowserProfileId(params.profileId), caller }
      )
    })()
  }
  const hasEngine = engineAvailable()
  const createOnEngine = async (): Promise<unknown> => {
    const created = await forward([params, caller])
    if (
      hasEngine &&
      browserTabCreateClientPageStartsActive(params?.activate) &&
      host.getRuntimeBrowserPageRegistry().pagesOf().length > 0
    ) {
      await yieldClientPageSelection(host, params?.worktree)
    }
    return created
  }
  // Engine tabs reach no client: this host's own agents get one only by asking (--headless).
  const refuseEngine =
    hasEngine && !(params?.placement || caller?.pairedDeviceId || caller?.opensPageLink)
  const engineOr = (mismatch: string | null): (() => Promise<unknown>) =>
    refuseEngine ? () => Promise.reject(hiddenEngineTabRefusal(mismatch)) : createOnEngine
  // The engine keeps profiles topod cannot describe to a desktop.
  if (hasEngine && params?.profileId && params.profileId !== DEFAULT_BROWSER_PROFILE_ID) {
    return engineOr(`Browser profile ${params.profileId} exists only in this host's own browser.`)()
  }
  const mismatch = pairedDesktopTabMismatch(params)
  // An older desktop can't be asked, but one already hosting here can still take the tab.
  const asked = opensOnPairedDesktop(host, params, caller, hasEngine)
  if (asked || (refuseEngine && mismatch === null && hasPairedPageHost(host))) {
    const fallback = engineOr(null)
    return createBrowserPageOnPairedHost(
      host,
      params ?? {},
      topodBrowserProfileId(params?.profileId),
      hasEngine && asked ? async () => requireCreatedPage(await fallback()) : undefined,
      caller?.signal
    )
  }
  return engineOr(mismatch)()
}

=======
>>>>>>> f3ba9f737172b9425c9da3a11b6c4c86387aad32:src/main/orcad/browser-providers/orcad-client-page-commands.ts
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
    isRecord(value) &&
    Array.isArray(value.tabs) &&
    value.tabs.every(
      (tab: unknown) =>
        isRecord(tab) && typeof tab.browserPageId === 'string' && typeof tab.active === 'boolean'
    )
  )
}

function isTabShowResult(value: unknown): value is BrowserTabShowResult {
  return isRecord(value) && isRecord(value.tab) && typeof value.tab.browserPageId === 'string'
}

function isTabSwitchResult(value: unknown): value is BrowserTabSwitchResult {
  return isRecord(value) && typeof value.browserPageId === 'string'
}

function callTabQuery(
  queries: BrowserClientPageQueries,
  name: (typeof LOGICAL_TAB_QUERIES)[number],
  args: unknown[]
): unknown {
  const params: Record<string, unknown> = isRecord(args[0]) ? args[0] : {}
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
