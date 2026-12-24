import { redactBrowserMetadata } from '../../../../shared/browser/browser-metadata-redaction'
import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { BrowserError } from '../../../browser/browser-error'
import { stripWithheldActionEffectsPage } from '../../../browser/agent-browser/agent-browser-withheld-page-text'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import {
  publishCreatedBrowserSessionTab,
  publishSwitchedBrowserSessionTab,
  resolveBrowserTabCreateFocus
} from '../../../runtime/browser/tabs/browser-tab-create-publication'
import {
  proxyElectronSidecarScreencast,
  type SidecarScreencastStreamOptions
} from './electron-sidecar-screencast-proxy'
import { resolveTargetClientPage } from '../orcad-client-page-profiles'
import { parseSidecarCertificateFailure } from './electron-sidecar-tab-schemas'
import type {
  ElectronSidecarPage,
  ElectronSidecarPageMetaPatch,
  ElectronSidecarTabRegistry
} from './electron-sidecar-tab-registry'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSidecarScreencastStreamOptions(value: unknown): value is SidecarScreencastStreamOptions {
  return isRecord(value) && typeof value.sendBinary === 'function'
}

export function sidecarTabMetaPatch(raw: Record<string, unknown>): ElectronSidecarPageMetaPatch {
  const err = isRecord(raw.loadError) ? raw.loadError : null
  const loadError =
    err &&
    typeof err.code === 'number' &&
    typeof err.description === 'string' &&
    typeof err.validatedUrl === 'string'
      ? { code: err.code, description: err.description, validatedUrl: err.validatedUrl }
      : undefined
  const certificateFailure =
    'certificateFailure' in raw ? parseSidecarCertificateFailure(raw.certificateFailure) : undefined
  return {
    ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
    ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
    ...(typeof raw.profileId === 'string' ? { profileId: raw.profileId } : {}),
    ...(typeof raw.loading === 'boolean' ? { loading: raw.loading } : {}),
    ...(typeof raw.canGoBack === 'boolean' ? { canGoBack: raw.canGoBack } : {}),
    ...(typeof raw.canGoForward === 'boolean' ? { canGoForward: raw.canGoForward } : {}),
    ...(typeof raw.faviconUrl === 'string' || raw.faviconUrl === null
      ? { faviconUrl: raw.faviconUrl }
      : {}),
    ...('loadError' in raw ? { loadError } : {}),
    ...(certificateFailure !== undefined ? { certificateFailure } : {})
  }
}

export const SIDECAR_CREATE_STRIPPED_KEYS = [
  'split',
  'splitFromTabId',
  'targetGroupId',
  'afterTabId',
  'browserTabId',
  'navigation',
  'activate'
] as const

export function applySidecarTabMetaPatch(
  page: ElectronSidecarPage,
  patch: ElectronSidecarPageMetaPatch
): boolean {
  let changed = false
  const put = <T>(val: T | undefined, cur: T, assign: (v: T) => void): void => {
    if (val !== undefined && val !== cur) {
      assign(val)
      changed = true
    }
  }
  put(patch.url, page.url, (v) => (page.url = v))
  put(patch.title, page.title, (v) => (page.title = v))
  put(patch.profileId, page.profileId, (v) => (page.profileId = v))
  put(patch.loading, page.loading, (v) => (page.loading = v))
  put(patch.canGoBack, page.canGoBack, (v) => (page.canGoBack = v))
  put(patch.canGoForward, page.canGoForward, (v) => (page.canGoForward = v))
  if ('faviconUrl' in patch && page.faviconUrl !== patch.faviconUrl) {
    page.faviconUrl = patch.faviconUrl
    changed = true
  }
  if ('loadError' in patch && !sameNullableFields(page.loadError, patch.loadError)) {
    page.loadError = patch.loadError
    changed = true
  }
  if ('certificateFailure' in patch) {
    const nextCert = patch.certificateFailure
      ? { ...patch.certificateFailure, browserPageId: page.publicPageId }
      : patch.certificateFailure
    if (!sameNullableFields(page.certificateFailure, nextCert)) {
      page.certificateFailure = nextCert
      changed = true
    }
  }
  return changed
}

function sameNullableFields(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined
): boolean {
  if (a === b || !a || !b) {
    return a === b
  }
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key])
}

/** Retires sidecar browser rows from every host when the sidecar stops or drops pages. */
export function retireSidecarPages(
  hosts: Iterable<RuntimeBrowserCommandHost>,
  pages: readonly ElectronSidecarPage[]
): void {
  for (const page of pages) {
    if (!page.worktreeId) {
      continue
    }
    for (const host of hosts) {
      host.retireRuntimeOwnedBrowserSessionTab?.(page.worktreeId, page.publicPageId)
    }
  }
}

/** Builds redacted session tab rows from one workspace's sidecar pages. */
export function buildSidecarSessionTabs(
  pages: Iterable<ElectronSidecarPage>,
  activePageId: string | undefined
): RuntimeMobileSessionBrowserTab[] {
  const rows: RuntimeMobileSessionBrowserTab[] = []
  for (const page of pages) {
    rows.push(
      redactBrowserMetadata({
        type: 'browser',
        id: page.publicPageId,
        title: page.title || page.url || 'Browser',
        browserWorkspaceId: page.publicPageId,
        browserPageId: page.publicPageId,
        ...(page.profileId ? { browserProfileId: page.profileId } : {}),
        url: page.url || 'about:blank',
        loading: page.loading,
        canGoBack: page.canGoBack,
        canGoForward: page.canGoForward,
        ...(page.faviconUrl !== undefined ? { faviconUrl: page.faviconUrl } : {}),
        ...(page.loadError !== undefined ? { loadError: page.loadError } : {}),
        ...(page.certificateFailure !== undefined
          ? { certificateFailure: page.certificateFailure }
          : {}),
        isActive: page.publicPageId === activePageId
      })
    )
  }
  return rows
}

const EMPTY_SIDECAR_SESSION_TABS: readonly RuntimeMobileSessionBrowserTab[] = Object.freeze([])

/** Projects live sidecar pages in a workspace as server-hosted session tab rows. */
export function projectSidecarSessionTabs(
  tabs: ElectronSidecarTabRegistry,
  worktreeId: string
): readonly RuntimeMobileSessionBrowserTab[] {
  return tabs.sessionTabsForWorktree(worktreeId)
}

/** Single-probe reader for a synchronous multi-workspace pass (never hold across awaits). */
export function createSidecarSessionTabsReader(
  tabs: ElectronSidecarTabRegistry,
  canStream: () => boolean
): (worktreeId: string) => readonly RuntimeMobileSessionBrowserTab[] {
  if (!tabs.hasAnyPages() || !canStream()) {
    return () => EMPTY_SIDECAR_SESSION_TABS
  }
  return (worktreeId) => projectSidecarSessionTabs(tabs, worktreeId)
}

export async function publishSidecarCreatedTab(
  host: RuntimeBrowserCommandHost,
  worktreeId: string,
  publicPageId: string,
  original: Record<string, unknown>,
  rawCaller: unknown
): Promise<void> {
  const caller = isRecord(rawCaller) ? rawCaller : undefined
  host.notifyHeadlessBrowserSessionTabsChanged?.(worktreeId)
  const nav = original.navigation
  const focus = resolveBrowserTabCreateFocus({
    activate: typeof original.activate === 'boolean' ? original.activate : undefined,
    navigation:
      nav === 'all' || nav === 'caller' || nav === 'clients' || nav === 'host' ? nav : undefined,
    clientKind:
      caller?.clientKind === 'mobile' || caller?.clientKind === 'runtime'
        ? caller.clientKind
        : undefined,
    selectsHostList:
      typeof caller?.selectsHostList === 'boolean' ? caller.selectsHostList : undefined
  })
  await publishCreatedBrowserSessionTab(host, {
    placementKind: 'offscreen',
    browserPageId: publicPageId,
    worktreeId,
    focus,
    ...(typeof caller?.pairedDeviceId === 'string'
      ? { clientNavigationId: caller.pairedDeviceId }
      : {}),
    ...(caller?.opensPageLink === true ? { opensPageLink: true } : {}),
    ...(typeof caller?.followsFromTabId === 'string'
      ? { followsFromTabId: caller.followsFromTabId }
      : {}),
    ...(typeof original.targetGroupId === 'string' ? { targetGroupId: original.targetGroupId } : {})
  })
}

export async function publishSidecarSwitchedTab(
  host: RuntimeBrowserCommandHost,
  worktreeId: string,
  publicPageId: string,
  focus: boolean | undefined
): Promise<void> {
  await publishSwitchedBrowserSessionTab(host, {
    placementKind: 'client',
    browserPageId: publicPageId,
    worktreeId,
    focus
  })
}

export async function invokeElectronSidecarScreencast(input: {
  host: RuntimeBrowserCommandHost
  metadata: RuntimeMetadata
  tabs: ElectronSidecarTabRegistry
  canStream: boolean
  original: Record<string, unknown>
  rawStream: unknown
  onMissingPage: (page: ElectronSidecarPage) => void
}) {
  const { host, metadata, tabs, canStream, original, rawStream, onMissingPage } = input
  if (!canStream) {
    throw new BrowserError(
      'browser_screencast_unavailable',
      'The installed Orca app that runs this server’s browser does not support screencast.'
    )
  }
  if (!isSidecarScreencastStreamOptions(rawStream)) {
    throw new BrowserError(
      'browser_error',
      'Browser screencast requires a binary streaming transport.'
    )
  }
  const requestedPageId = typeof original.page === 'string' ? original.page : undefined
  const worktreeSelector = typeof original.worktree === 'string' ? original.worktree : undefined
  if (await resolveTargetClientPage(host, { page: requestedPageId, worktree: worktreeSelector })) {
    throw new BrowserError(
      'browser_error',
      'Client-hosted browser pages do not support server screencast.'
    )
  }
  const worktreeId = worktreeSelector
    ? (await host.resolveBrowserWorkspace(worktreeSelector)).id
    : undefined
  const targetPage = requestedPageId
    ? tabs.require(requestedPageId, worktreeId)
    : tabs.active(worktreeId)
  try {
    return await proxyElectronSidecarScreencast({
      metadata,
      targetPage,
      tabs,
      params: original,
      stream: rawStream,
      onReadyTab: (tab) => {
        if (
          tabs.updateMetadata(targetPage.publicPageId, sidecarTabMetaPatch(tab)) &&
          targetPage.worktreeId
        ) {
          host.notifyHeadlessBrowserSessionTabsChanged?.(targetPage.worktreeId)
        }
      }
    })
  } catch (error) {
    if (
      error instanceof BrowserError &&
      (error.code === 'browser_tab_not_found' || error.code === 'browser_tab_closed')
    ) {
      onMissingPage(targetPage)
    }
    throw error
  }
}

export async function syncSidecarTabMetadata(
  host: RuntimeBrowserCommandHost,
  tabs: ElectronSidecarTabRegistry,
  targetPage: ElectronSidecarPage | undefined,
  rewritten: unknown,
  canStream: boolean,
  worktreeId?: string
): Promise<unknown> {
  if (!isRecord(rewritten)) {
    return rewritten
  }
  const source = isRecord(rewritten.tab) ? rewritten.tab : rewritten
  if (targetPage && tabs.updateMetadata(targetPage.publicPageId, sidecarTabMetaPatch(source))) {
    if (canStream && targetPage.worktreeId) {
      host.notifyHeadlessBrowserSessionTabsChanged?.(targetPage.worktreeId)
    }
  }
  return stripWithheldActionEffectsPage(rewritten, {
    browserPageId: targetPage?.publicPageId,
    workspaceId: targetPage?.worktreeId ?? worktreeId
  })
}
