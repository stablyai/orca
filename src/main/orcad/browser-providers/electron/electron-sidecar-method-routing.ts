import {
  BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY,
  requiredBrowserExpectUrlCapability
} from '#shared/browser/runtime/browser-runtime-capabilities'
import {
  BROWSER_EXPECT_URL_UNSUPPORTED_CODE,
  BrowserExpectedUrlMismatch
} from '#shared/browser/client-hosting/browser-expected-url'
import { BrowserError } from '../../../browser/browser-error'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { isAgentRpcCaller } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { isForwardedPersonInput } from '../../../runtime/rpc/callers/sidecar-person-input'
import { browserExpectedUrlMismatchError } from '../../../browser/cdp/input/browser-expected-page-url'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import type {
  ElectronSidecarPage,
  ElectronSidecarTabRegistry
} from './electron-sidecar-tab-registry'
import {
  SidecarBrowserPageResult,
  SidecarBrowserTabListResult,
  type ElectronSidecarTab
} from './electron-sidecar-tab-schemas'
import { publishSidecarSwitchedTab } from './electron-sidecar-session-tabs'

export function buildSidecarRequestParams(
  method: string,
  original: Record<string, unknown>
): Record<string, unknown> {
  const params: Record<string, unknown> = {
    ...original,
    worktree: undefined,
    clipboardViewerId: undefined,
    // An older sidecar drops it and keeps treating the input as an agent's.
    personInput: isForwardedPersonInput(electronSidecarRuntimeMethodName(method)) || undefined
  }
  // The engine sees a local CLI request even for a viewer's scroll. Only agents need page reports.
  if (method === 'browserMouseMove' || method === 'browserMouseWheel') {
    const caller = getActiveRpcCaller()
    params.skipPointerEffects = caller && !isAgentRpcCaller(caller) ? true : undefined
  }
  if (params.captureClipboard === true) {
    const caller = getActiveRpcCaller()
    if (!caller || isAgentRpcCaller(caller)) {
      params.captureClipboard = undefined
    } else if (caller.kind === 'paired-device') {
      params.clipboardViewerId = caller.deviceId
    }
  }
  return params
}

export function assertSidecarExpectUrlSupported(
  method: string,
  params: Record<string, unknown>,
  sidecarCapabilities: readonly string[]
): void {
  if (
    params.expectUrl !== undefined &&
    !sidecarCapabilities.includes(requiredBrowserExpectUrlCapability(method))
  ) {
    throw new BrowserError(
      BROWSER_EXPECT_URL_UNSUPPORTED_CODE,
      'The installed Orca app that runs this server’s browser cannot check --expect-url. Update it or drop the flag.'
    )
  }
  // Older sidecars lack held-button preservation / neutral revocation cancel on mouseClick and strip inline x/y on mouseDown/Up.
  if (
    method === 'browserMouseClick' &&
    !sidecarCapabilities.includes(BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY)
  ) {
    throw new BrowserError(
      'browser_command_unavailable',
      'The installed Orca app that runs this server’s browser is too old for atomic `orca mouse click`. Update it or use `orca mouse move`, `mouse down`, and `mouse up`.'
    )
  }
  if (
    (method === 'browserMouseDown' || method === 'browserMouseUp') &&
    (params.x !== undefined || params.y !== undefined) &&
    !sidecarCapabilities.includes(BROWSER_MOUSE_CLICK_EXPECT_URL_CAPABILITY)
  ) {
    throw new BrowserError(
      'browser_command_unavailable',
      'The installed Orca app that runs this server’s browser is too old for positioned mouse down/up. Update it or run `orca mouse move` first.'
    )
  }
}

export function rewriteSidecarExpectUrlError(
  error: unknown,
  rewriteResult: (value: unknown) => unknown
): unknown {
  const mismatch =
    error instanceof BrowserError
      ? BrowserExpectedUrlMismatch.safeParse(rewriteResult(error.data))
      : null
  return mismatch?.success ? browserExpectedUrlMismatchError(mismatch.data) : error
}

export const TARGETLESS_BROWSER_METHODS: Record<string, true> = {
  browserProfileClearGoogleCookies: true,
  browserProfileClearDefaultCookies: true,
  browserProfileClearCookies: true,
  browserProfileCreate: true,
  browserProfileDelete: true,
  browserProfileDetectBrowsers: true,
  browserProfileImportFromBrowser: true,
  browserProfileListSourceSites: true,
  browserProfileCookieRefreshSource: true,
  browserProfileRefreshCookies: true,
  browserProfileSetDefault: true,
  browserProfileList: true,
  browserTabCreate: true,
  browserTabList: true
}

// RPC names that don't follow from the command name.
const RUNTIME_METHOD_NAMES: Record<string, string> = {
  browserOpenUrlOnClient: 'browser.openUrl',
  browserProceedCertificate: 'browser.certificate.proceed',
  browserSetViewport: 'browser.viewport',
  browserSetGeolocation: 'browser.geolocation',
  browserConsoleLog: 'browser.console',
  browserNetworkLog: 'browser.network'
}

export function electronSidecarRuntimeMethodName(browserMethod: string): string {
  const named = RUNTIME_METHOD_NAMES[browserMethod]
  if (named) {
    return named
  }
  const suffix = browserMethod.slice('browser'.length)
  for (const group of ['Cookie', 'Intercept', 'Capture', 'Grab'] as const) {
    if (suffix.startsWith(group)) {
      const action = suffix.slice(group.length)
      return `browser.${group.toLowerCase()}.${action[0].toLowerCase()}${action.slice(1)}`
    }
  }
  for (const storage of ['StorageLocal', 'StorageSession'] as const) {
    if (suffix.startsWith(storage)) {
      const action = suffix.slice(storage.length)
      const area = storage === 'StorageLocal' ? 'local' : 'session'
      return `browser.storage.${area}.${action[0].toLowerCase()}${action.slice(1)}`
    }
  }
  return `browser.${suffix[0].toLowerCase()}${suffix.slice(1)}`
}

export function resolveSidecarRequestTarget(args: {
  method: string
  rpcMethod: string
  params: Record<string, unknown>
  tabs: ElectronSidecarTabRegistry
  worktreeId?: string
  requestedPageId?: string
  requestedIndex?: number
  initialTargetPage?: ElectronSidecarPage
}): { rpcMethod: string; targetPage?: ElectronSidecarPage } {
  const { method, params, tabs, worktreeId, requestedPageId, requestedIndex } = args
  let { rpcMethod } = args
  let targetPage = args.initialTargetPage
  if (method === 'browserTabCurrent' && worktreeId) {
    targetPage = tabs.active(worktreeId)
    rpcMethod = 'browser.tabShow'
    params.page = targetPage.sidecarPageId
  } else if (method === 'browserTabSwitch' || method === 'browserTabClose') {
    targetPage = requestedPageId
      ? tabs.require(requestedPageId, worktreeId)
      : requestedIndex !== undefined
        ? tabs.pageAt(worktreeId, requestedIndex)
        : worktreeId
          ? tabs.active(worktreeId)
          : undefined
    if (targetPage) {
      params.page = targetPage.sidecarPageId
      delete params.index
    }
  } else if (requestedPageId && method !== 'browserTabCreate') {
    targetPage = tabs.require(requestedPageId, worktreeId)
    params.page = targetPage.sidecarPageId
  } else if (worktreeId && !TARGETLESS_BROWSER_METHODS[method]) {
    targetPage = tabs.active(worktreeId)
    params.page = targetPage.sidecarPageId
  }
  return { rpcMethod, targetPage }
}

export function reconcileSidecarTabList(
  host: RuntimeBrowserCommandHost,
  tabs: ElectronSidecarTabRegistry,
  result: unknown,
  worktreeId: string | undefined,
  canStream: boolean,
  onRemoved: (page: ElectronSidecarPage) => void
): { tabs: ElectronSidecarTab[]; [key: string]: unknown } {
  const listed = SidecarBrowserTabListResult.parse(result)
  const reconciled = tabs.reconcileTabs(listed.tabs, worktreeId, {
    onRemoved,
    onChangedWorktree: (id) => canStream && host.notifyHeadlessBrowserSessionTabsChanged?.(id)
  })
  return { ...listed, tabs: reconciled }
}

export async function recordSidecarSwitchedTab(
  host: RuntimeBrowserCommandHost,
  tabs: ElectronSidecarTabRegistry,
  result: unknown,
  requestedIndex: number | undefined,
  focus: boolean | undefined,
  canStream: boolean
): Promise<{ browserPageId: string; switched?: number }> {
  const switched = SidecarBrowserPageResult.parse(result)
  const page = tabs.pageForSidecar(switched.browserPageId)
  if (page) {
    tabs.setActive(page)
    if (page.worktreeId && canStream) {
      await publishSidecarSwitchedTab(host, page.worktreeId, page.publicPageId, focus)
    }
  }
  return {
    ...switched,
    ...(requestedIndex !== undefined ? { switched: requestedIndex } : {}),
    browserPageId: tabs.publicPageId(switched.browserPageId)
  }
}

export function recordSidecarClonedTab(
  host: RuntimeBrowserCommandHost,
  tabs: ElectronSidecarTabRegistry,
  result: unknown,
  targetPage: ElectronSidecarPage | undefined,
  profileId: unknown,
  canStream: boolean
): unknown {
  const cloned = SidecarBrowserPageResult.parse(result)
  const page = tabs.register(cloned.browserPageId, undefined, targetPage?.worktreeId, {
    ...(targetPage ? { url: targetPage.url, title: targetPage.title } : {}),
    profileId: typeof profileId === 'string' ? profileId : targetPage?.profileId
  })
  if (page.worktreeId && canStream) {
    host.notifyHeadlessBrowserSessionTabsChanged?.(page.worktreeId)
  }
  return tabs.rewriteResult(result)
}
