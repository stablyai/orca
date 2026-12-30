/** Only orcad-local CLI browser calls forward to desktops; paired clients must never bounce back. */
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { TabCloseBatch } from '#shared/rpc-contract/browser/browser-interaction-params'
import { BrowserError } from '../../browser/browser-error'
import { stripWithheldActionEffectsPage } from '../../browser/agent-browser/agent-browser-withheld-page-text'
import { assertUploadFilesExist } from '../../browser/cdp/input/browser-upload-files'
import {
  DESKTOP_BROWSER_BRIDGE_METHOD_CAPABILITIES,
  DESKTOP_BROWSER_BRIDGE_MOUSE_CLICK_EXPECT_URL_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
  DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE,
  DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
  desktopBrowserBridgeUnroutedMessage,
  isDesktopBrowserBridgeMethod
} from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { BROWSER_EXPECT_URL_UNSUPPORTED_CODE } from '../../../shared/browser/client-hosting/browser-expected-url'
import {
  BROWSER_WAIT_REQUEST_MARGIN_MS,
  browserWaitRequestTimeoutMs,
  isBrowserWaitPause
} from '../../../shared/browser/automation/browser-wait-timeout'
import type { RpcCallerIdentity } from '../rpc/callers/rpc-caller-identity'
import { assertClientOpenableUrl } from '../browser/client-pages/browser-client-page-opening'
import type { DesktopBrowserBridgeRegistry } from './desktop-browser-bridge-registry'
import {
  desktopBrowserBridgePageTarget,
  type DesktopBrowserBridgeRoutingTarget
} from './desktop-browser-bridge-routing-state'
import { isPlainRecord } from '../../../shared/validation/plain-record'

export type DesktopBrowserBridgeRoute = { handled: false } | { handled: true; result: unknown }

const DEFAULT_TIMEOUT_MS = 60_000
const MAX_TIMEOUT_MS = 10 * 60_000
const DOWNLOAD_TIMEOUT_MS = 65_000

export async function routeDesktopBrowserBridgeRpc(options: {
  method: string
  params: unknown
  caller: RpcCallerIdentity | undefined
  requester?: Pick<DesktopBrowserBridgeRoutingTarget, 'agentSessionId' | 'terminalHandle'>
  hostEnabled: boolean
  registry: DesktopBrowserBridgeRegistry
  localBrowserAvailable: boolean | (() => boolean)
  resolveWorkspace(selector: string): Promise<{ id: string }>
  signal?: AbortSignal
}): Promise<DesktopBrowserBridgeRoute> {
  const { method } = options
  if (
    !options.hostEnabled ||
    options.caller?.kind !== 'local-cli' ||
    !method.startsWith('browser.')
  ) {
    return { handled: false }
  }
  // Map open-url to older desktops' tabCreate surface, preserving scope/URL/focus rules.
  const forwardedMethod = method === 'browser.openUrl' ? 'browser.tabCreate' : method
  const forwarded = isDesktopBrowserBridgeMethod(forwardedMethod)
  const params: Record<string, unknown> = isPlainRecord(options.params) ? { ...options.params } : {}
  const page = desktopBrowserBridgePageTarget(forwardedMethod, params)
  const routingTarget: DesktopBrowserBridgeRoutingTarget = {
    ...(page ? { page } : {}),
    ...(options.requester?.agentSessionId
      ? { agentSessionId: options.requester.agentSessionId }
      : {}),
    ...(options.requester?.terminalHandle
      ? { terminalHandle: options.requester.terminalHandle }
      : {})
  }
  if (!options.registry.hasAttachment()) {
    if (!forwarded) {
      return { handled: false }
    }
    const localBrowserAvailable =
      typeof options.localBrowserAvailable === 'function'
        ? options.localBrowserAvailable()
        : options.localBrowserAvailable
    if (localBrowserAvailable) {
      return { handled: false }
    }
    const unroutedReason = options.registry.unroutedReason(routingTarget)
    if (unroutedReason) {
      throw new BrowserError(
        DESKTOP_BROWSER_BRIDGE_UNROUTED_CODE,
        desktopBrowserBridgeUnroutedMessage(unroutedReason)
      )
    }
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
      DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_MESSAGE
    )
  }
  // Never fall back to this host's own browser: goto and click act on the desktop tab.
  if (!forwarded) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      `${notForwardedReason(method)} Nothing ran in this host's own browser.`
    )
  }
  // A pause cannot finish early, so one longer than the forward deadline would leave the desktop page busy after we give up.
  if (
    forwardedMethod === 'browser.wait' &&
    isBrowserWaitPause(params) &&
    browserWaitRequestTimeoutMs(params.timeout) > MAX_TIMEOUT_MS
  ) {
    throw new BrowserError(
      'invalid_argument',
      `wait --timeout ${String(params.timeout)} is too long for a desktop browser shared with an SSH host; the longest pause it can forward is --timeout ${MAX_TIMEOUT_MS - BROWSER_WAIT_REQUEST_MARGIN_MS}. Split it into shorter waits.`
    )
  }
  if (forwardedMethod === 'browser.tabCreate' && params.profileId !== undefined) {
    throw new BrowserError(
      'invalid_argument',
      'tab create --profile is not available from an SSH host; the desktop picks the profile for new tabs. Drop --profile, or open the tab on the desktop.'
    )
  }
  if (
    forwardedMethod === 'browser.tabCreate' &&
    isPlainRecord(params.placement) &&
    params.placement.kind === 'thisDevice'
  ) {
    throw new BrowserError(
      'invalid_argument',
      '--on-this-device works only from the computer whose Orca desktop shows the tab. Drop it, or open the tab on the desktop.'
    )
  }
  // Every later command goes to the desktop, so a tab in this host's own browser would be unreachable.
  if (forwardedMethod === 'browser.tabCreate' && params.placement !== undefined) {
    throw new BrowserError(
      'invalid_argument',
      'tab create --headless is not available while an Orca desktop shares its browser with this host; browser commands go to that desktop. Drop --headless.'
    )
  }
  if (method === 'browser.openUrl') {
    assertClientOpenableUrl(String(params.url))
  }
  let workspaceId: string | undefined
  // Only orcad can resolve its host's path/branch/active selectors.
  if (typeof params.worktree === 'string' && params.worktree.length > 0) {
    workspaceId = (await options.resolveWorkspace(params.worktree)).id
    params.worktree = `id:${workspaceId}`
  } else {
    delete params.worktree
  }
  const hostFiles = await hostFileTransfer(forwardedMethod, params)
  // Select after the last await: another desktop can attach while resolving workspace or files.
  const batch = method === 'browser.tabCloseBatch' ? TabCloseBatch.parse(params) : undefined
  const selected = options.registry.selectAttachment(
    batch ? { ...routingTarget, page: batch.pages[0] } : routingTarget
  )
  // Each page must independently route to the same attachment before any close can start.
  if (
    batch &&
    batch.pages
      .slice(1)
      .some(
        (id) =>
          options.registry.selectAttachment({ ...routingTarget, page: id }).attachmentId !==
          selected.attachmentId
      )
  ) {
    throw new BrowserError('invalid_argument', 'Close pages from one desktop at a time.')
  }
  const { attachmentId, enforcesExpectUrl, capabilities } = selected
  const declares = (capability: string): boolean => capabilities?.includes(capability) === true
  if (
    params.expectUrl !== undefined &&
    (!enforcesExpectUrl ||
      (forwardedMethod === 'browser.mouseClick' &&
        !declares(DESKTOP_BROWSER_BRIDGE_MOUSE_CLICK_EXPECT_URL_CAPABILITY)))
  ) {
    throw new BrowserError(
      BROWSER_EXPECT_URL_UNSUPPORTED_CODE,
      'The Orca desktop sharing its browser cannot check --expect-url. Update Orca on that desktop or drop the flag.'
    )
  }
  // Refused, not dropped: an older desktop would open the tab behind the visible one.
  if (
    forwardedMethod === 'browser.tabCreate' &&
    params.activate === true &&
    !declares(DESKTOP_BROWSER_BRIDGE_TAB_CREATE_FOCUS_CAPABILITY)
  ) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      'The Orca desktop sharing its browser is too old to bring a new tab to the front. Update Orca on that desktop or drop --focus.'
    )
  }
  // Older desktops lack neutral cancellation on revocation (and strip inline x/y on mouseDown/Up).
  if (
    forwardedMethod === 'browser.mouseClick' &&
    !declares(DESKTOP_BROWSER_BRIDGE_MOUSE_CLICK_EXPECT_URL_CAPABILITY)
  ) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      'The Orca desktop sharing its browser is too old for atomic `orca mouse click`. Update Orca on that desktop.'
    )
  }
  if (
    (forwardedMethod === 'browser.mouseDown' || forwardedMethod === 'browser.mouseUp') &&
    (params.x !== undefined || params.y !== undefined) &&
    !declares(DESKTOP_BROWSER_BRIDGE_MOUSE_CLICK_EXPECT_URL_CAPABILITY)
  ) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      'The Orca desktop sharing its browser is too old for positioned mouse down/up. Update Orca on that desktop or run `orca mouse move` first.'
    )
  }
  const required = DESKTOP_BROWSER_BRIDGE_METHOD_CAPABILITIES.get(forwardedMethod)
  if (required && !declares(required)) {
    throw new BrowserError(
      DESKTOP_BROWSER_BRIDGE_NOT_FORWARDED_CODE,
      `The Orca desktop sharing its browser is too old to run ${method} for this host. Update Orca on that desktop.`
    )
  }
  const result = await options.registry.forward(
    {
      method: forwardedMethod,
      params,
      ...(workspaceId ? { workspaceId } : {}),
      attachmentId,
      ...hostFiles
    },
    { timeoutMs: forwardTimeoutMs(forwardedMethod, params), signal: options.signal }
  )
  const resultPageId =
    isPlainRecord(result) && typeof result.browserPageId === 'string'
      ? result.browserPageId
      : undefined
  const paramPageId = typeof params.page === 'string' && params.page ? params.page : undefined
  const targetPageId = resultPageId ?? paramPageId
  return {
    handled: true,
    result: await stripWithheldActionEffectsPage(result, {
      ...(targetPageId ? { browserPageId: targetPageId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      // Caller --page may be a unifiedTabId alias or popup resolved only on the desktop.
      ...(resultPageId ? {} : { unverifiedPageId: true })
    })
  }
}

// The desktop never sees a path on this host: it reads named files from orcad and streams downloads back.
async function hostFileTransfer(
  method: string,
  params: Record<string, unknown>
): Promise<{ readablePaths?: string[]; downloadPath?: string }> {
  if (method === 'browser.upload') {
    const files: unknown[] = Array.isArray(params.files) ? params.files : []
    const paths = files.filter((file): file is string => typeof file === 'string')
    const relative = files.find((file) => typeof file !== 'string' || !path.isAbsolute(file))
    if (relative !== undefined) {
      throw new BrowserError(
        'invalid_argument',
        `Cannot upload ${String(relative)}: use an absolute path`
      )
    }
    // Same refusal as a local upload, before the desktop is asked for anything.
    await assertUploadFilesExist(paths)
    for (const file of paths) {
      if ((await stat(file)).isDirectory()) {
        throw new BrowserError(
          'invalid_argument',
          `Cannot upload ${file}: a desktop tab can only take files from an SSH host, not folders`
        )
      }
    }
    return { readablePaths: paths }
  }
  if (method !== 'browser.download') {
    return {}
  }
  const downloadPath = params.path
  if (typeof downloadPath !== 'string' || !path.isAbsolute(downloadPath)) {
    throw new BrowserError(
      'invalid_argument',
      `--path must be an absolute path: ${String(downloadPath)}`
    )
  }
  delete params.path
  return { downloadPath }
}

function forwardTimeoutMs(method: string, params: Record<string, unknown>): number {
  if (method === 'browser.download') {
    // The desktop answers by its 50 s download deadline; leave that room inside its own deadline.
    return DOWNLOAD_TIMEOUT_MS
  }
  return method === 'browser.wait'
    ? Math.min(browserWaitRequestTimeoutMs(params.timeout), MAX_TIMEOUT_MS)
    : DEFAULT_TIMEOUT_MS
}

function notForwardedReason(method: string): string {
  if (
    method.startsWith('browser.cookie.') ||
    method.startsWith('browser.intercept.') ||
    method.startsWith('browser.capture.') ||
    method === 'browser.setHeaders' ||
    method === 'browser.setCredentials'
  ) {
    return "An SSH host can't read or change the desktop browser's cookies, request headers or credentials."
  }
  if (method === 'browser.clipboardRead') {
    return "An SSH host can't read the desktop clipboard."
  }
  if (method === 'browser.clipboardWrite') {
    return "An SSH host can't use the desktop clipboard. Use orca type or orca fill instead."
  }
  if (method === 'browser.exec') {
    return "An SSH host can't run raw agent-browser commands on the desktop. Use the named orca browser commands instead."
  }
  if (method === 'browser.certificate.proceed') {
    return 'Only someone at the desktop can accept a certificate warning in its browser.'
  }
  if (method.startsWith('browser.identity.')) {
    return 'Browser identity is a setting of the Orca desktop that shares its browser with this host. Change it there in Settings › Browser.'
  }
  if (/^browser\.(profile|tabProfile|tabSetProfile)/.test(method)) {
    return 'Browser profiles belong to the Orca desktop that shares its browser with this host. Pick or change them there.'
  }
  if (method.startsWith('browser.extension')) {
    return 'Browser extensions belong to the Orca desktop that shares its browser with this host. Manage them there.'
  }
  return `${method} is not available from an SSH host.`
}
