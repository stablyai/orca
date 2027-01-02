import type { respondToStreamedBrowserPagePrompt } from '../../../browser/guest-lifecycle/prompts/browser-page-prompts'
import type {
  BrowserExtensionListParams,
  BrowserExtensionReloadParams,
  BrowserExtensionReloadResult,
  BrowserExtensionSummaryListResult
} from '../../../../shared/browser/extensions/browser-extension-types'
import type {
  BrowserIdentityModeSetResult,
  BrowserIdentityModeStatus,
  BrowserUserAgentMode
} from '../../../../shared/browser/identity/browser-user-agent-mode'
import { BrowserError } from '../../../browser/browser-error'

import {
  BROWSER_UNAVAILABLE_ERROR_CODE,
  browserUnavailableMessage
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionBrowserTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeBrowserUnavailableReason } from '../../../../shared/remote-runtime/protocol/runtime-capability-degradation'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../commands/browser-commands'
import { closeBrowserPageWithoutEngine } from '../client-pages/browser-client-page-close'
import { notifyRuntimeBrowserEngineTabsChanged } from './runtime-browser-engine-tab-events'

/** Inject Electron browser construction to keep Chromium imports out of Node hosts; type imports remain safe.
 * Node hosts use external providers or reject browser_unavailable and hide capability; never silently succeed with a stub. */

export type RuntimeBrowserCommandsFactory = (
  host: RuntimeBrowserCommandHost
) => RuntimeBrowserCommands

export type RuntimeBrowserIdentity = {
  get(): Promise<BrowserIdentityModeStatus>
  set(
    mode: BrowserUserAgentMode,
    options: { reset?: boolean }
  ): Promise<BrowserIdentityModeSetResult>
}

export type RuntimeBrowserEngineSessionTabsReader = (
  worktreeId: string
) => readonly RuntimeMobileSessionBrowserTab[]

const EMPTY_ENGINE_SESSION_TABS: readonly RuntimeMobileSessionBrowserTab[] = Object.freeze([])
const emptyEngineSessionTabsReader: RuntimeBrowserEngineSessionTabsReader = () =>
  EMPTY_ENGINE_SESSION_TABS

export type RuntimeBrowserCommandsFactoryOptions = {
  answerPagePrompt?: typeof respondToStreamedBrowserPagePrompt
  /** The provider creates pages against this runtime's client-host lease registry. */
  clientHosting?: boolean
  /** Only the desktop installs access to its local extension manager. */
  extensions?: {
    list(params: BrowserExtensionListParams): Promise<BrowserExtensionSummaryListResult>
    reload(params: BrowserExtensionReloadParams): Promise<BrowserExtensionReloadResult>
  }
  /** Capabilities only the browser engine can serve; absent means none. */
  supportsEngineCapability?: (capability: string) => boolean
  /** Streamable engine pages in a workspace (e.g. orcad's Electron sidecar). */
  listEngineSessionTabs?: (worktreeId: string) => readonly RuntimeMobileSessionBrowserTab[]
  /** Single-probe reader for synchronous multi-workspace inventory passes. */
  createEngineSessionTabsReader?: () => RuntimeBrowserEngineSessionTabsReader
  /** Owning workspace of a live tab in an out-of-process browser engine (orcad sidecar/Chromium). */
  getWorktreeIdForTab?: (browserPageId: string) => string | undefined
  /** An engine process with its own identity setting; null while it can't serve one. */
  identity?: () => RuntimeBrowserIdentity | null
  /** Client pages live in this runtime's own registries, so they need no healthy engine. */
  clientHostingWithoutEngine?: boolean
  /** A host that can only put client pages on the Default profile still lists its own, richer profiles. */
  limitsClientPagesToDefaultProfile?: boolean
  /** The provider owns browser pages without a renderer window. */
  headless?: boolean
  /** Live health probe; failure must remove advertised capability. */
  isAvailable?: () => boolean
}

let currentFactory: RuntimeBrowserCommandsFactory | null = null
let currentOptions: RuntimeBrowserCommandsFactoryOptions = {}
let activeEngineSessionTabsReader: RuntimeBrowserEngineSessionTabsReader | null = null

export function setRuntimeBrowserCommandsFactory(
  factory: RuntimeBrowserCommandsFactory | null,
  options: RuntimeBrowserCommandsFactoryOptions = {}
): void {
  const changed = currentFactory !== factory
  currentFactory = factory
  currentOptions = factory ? options : {}
  activeEngineSessionTabsReader = null
  if (changed) {
    notifyRuntimeBrowserEngineTabsChanged()
  }
}
export function runtimeBrowserCommandsFactoryIsAvailable(): boolean {
  if (!currentFactory) {
    return false
  }
  try {
    return currentOptions.isAvailable?.() !== false
  } catch {
    return false
  }
}

export function runtimeBrowserCommandsFactoryIsHeadless(): boolean {
  return runtimeBrowserCommandsFactoryIsAvailable() && currentOptions.headless === true
}

export function runtimeBrowserCommandsFactorySupportsClientHosting(): boolean {
  if (currentFactory && currentOptions.clientHostingWithoutEngine === true) {
    return true
  }
  return runtimeBrowserCommandsFactoryIsAvailable() && currentOptions.clientHosting === true
}

/** Desktop-hosted pages here take the Default profile only, so the host's Profile switcher cannot apply. */
export function runtimeBrowserCommandsFactoryLimitsClientPagesToDefaultProfile(): boolean {
  // As in runtimeBrowserCommandsFactorySupportsClientHosting: an engine-less host declares hosting statically, a probe only gates engine-backed hosts.
  if (currentOptions.clientHostingWithoutEngine === true) {
    return currentOptions.limitsClientPagesToDefaultProfile === true
  }
  return runtimeBrowserCommandsFactoryIsAvailable()
    ? currentOptions.limitsClientPagesToDefaultProfile === true
    : false
}

export function runtimeBrowserCommandsFactorySupportsEngineCapability(capability: string): boolean {
  return (
    runtimeBrowserCommandsFactoryIsAvailable() &&
    currentOptions.supportsEngineCapability?.(capability) === true
  )
}

function buildRuntimeBrowserEngineSessionTabsReader(): RuntimeBrowserEngineSessionTabsReader {
  if (!currentFactory) {
    return emptyEngineSessionTabsReader
  }
  if (currentOptions.createEngineSessionTabsReader) {
    return currentOptions.createEngineSessionTabsReader()
  }
  const list = currentOptions.listEngineSessionTabs
  if (!list || !runtimeBrowserCommandsFactoryIsAvailable()) {
    return emptyEngineSessionTabsReader
  }
  return (worktreeId) => list(worktreeId)
}

/** Single-probe reader for a synchronous projection pass across workspaces. */
export function createRuntimeBrowserEngineSessionTabsReader(): RuntimeBrowserEngineSessionTabsReader {
  return activeEngineSessionTabsReader ?? buildRuntimeBrowserEngineSessionTabsReader()
}

/** Lazy single-probe reader: probes only on first lookup so browser-less workspaces do 0 probes. */
export function createLazyRuntimeBrowserEngineSessionTabsReader(): RuntimeBrowserEngineSessionTabsReader {
  let reader: RuntimeBrowserEngineSessionTabsReader | undefined
  return (worktreeId) =>
    (activeEngineSessionTabsReader ?? (reader ??= buildRuntimeBrowserEngineSessionTabsReader()))(
      worktreeId
    )
}

/** Reuse one engine liveness probe across a synchronous multi-workspace pass (never across awaits). */
export function withRuntimeBrowserEngineSessionTabsPass<T>(
  consume: () => T extends PromiseLike<unknown> ? never : T
): T {
  if (activeEngineSessionTabsReader !== null) {
    return consume()
  }
  let reader: RuntimeBrowserEngineSessionTabsReader | undefined
  activeEngineSessionTabsReader = (worktreeId) =>
    (reader ??= buildRuntimeBrowserEngineSessionTabsReader())(worktreeId)
  try {
    return consume()
  } finally {
    activeEngineSessionTabsReader = null
  }
}

/** Streamable engine tabs for a workspace when the host has an out-of-process browser engine (orcad sidecar). */
export function runtimeBrowserEngineSessionTabs(
  worktreeId: string
): readonly RuntimeMobileSessionBrowserTab[] {
  return createRuntimeBrowserEngineSessionTabsReader()(worktreeId)
}

/** Owning workspace of a live tab in an out-of-process browser engine (orcad sidecar/Chromium). */
export function runtimeBrowserEngineWorktreeIdForTab(browserPageId: string): string | undefined {
  return runtimeBrowserCommandsFactoryIsAvailable()
    ? currentOptions.getWorktreeIdForTab?.(browserPageId)
    : undefined
}

/** True when an out-of-process engine owns any tab (or `browserPageId`) in `worktreeId`. */
export function hasRuntimeBrowserEngineSessionTab(
  worktreeId: string,
  browserPageId?: string
): boolean {
  const tabs = runtimeBrowserEngineSessionTabs(worktreeId)
  return browserPageId === undefined
    ? tabs.length > 0
    : tabs.some((tab) => tab.browserPageId === browserPageId)
}

/** True when an out-of-process engine host has live or previously published non-client engine rows to reconcile. */
export function hasEngineBrowserRowsToReconcile(
  worktreeId: string,
  storedTabs?: readonly { type: string; placement?: { kind?: string } }[]
): boolean {
  if (!currentOptions.listEngineSessionTabs && !currentOptions.createEngineSessionTabsReader) {
    return false
  }
  return (
    hasRuntimeBrowserEngineSessionTab(worktreeId) ||
    Boolean(storedTabs?.some((tab) => tab.type === 'browser' && tab.placement?.kind !== 'client'))
  )
}

/** Closes an engine browser tab if present, propagating real RPC errors and returning true when handled. */
export async function tryCloseRuntimeBrowserEngineTab(
  runtime: {
    browserTabClose(params: { worktree: string; page: string }): Promise<unknown>
    retireRuntimeOwnedBrowserSessionTab(worktreeId: string, browserPageId: string): void
  },
  worktreeId: string,
  browserPageId: string | null | undefined
): Promise<boolean> {
  if (!browserPageId || !hasRuntimeBrowserEngineSessionTab(worktreeId, browserPageId)) {
    return false
  }
  await runtime
    .browserTabClose({ worktree: `id:${worktreeId}`, page: browserPageId })
    .catch((error: unknown) => {
      if (
        !(
          error instanceof BrowserError &&
          (error.code === 'browser_tab_not_found' || error.code === 'browser_tab_closed')
        )
      ) {
        throw error
      }
    })
  runtime.retireRuntimeOwnedBrowserSessionTab(worktreeId, browserPageId)
  return true
}

/** Hosts without their own identity store (orcad) serve the browser engine's. */
export function runtimeBrowserEngineIdentity(): RuntimeBrowserIdentity | null {
  return runtimeBrowserCommandsFactoryIsAvailable() ? (currentOptions.identity?.() ?? null) : null
}

export type RuntimeBrowserUnavailableCause = {
  reason: RuntimeBrowserUnavailableReason
  detail?: string
}

let unavailableCause: RuntimeBrowserUnavailableCause | null = null

/** Only provider resolution can distinguish missing driver/config/launch failure; clear the note once a provider resolves. */
export function setRuntimeBrowserUnavailableCause(
  cause: RuntimeBrowserUnavailableCause | null
): void {
  unavailableCause = cause
}

/** Healthy factory wins; otherwise retain resolver evidence, or report engine death if none. Infer no unproven cause. */
export function runtimeBrowserUnavailableCause(): RuntimeBrowserUnavailableCause {
  if (currentFactory && runtimeBrowserCommandsFactoryIsAvailable()) {
    return { reason: 'desktop_window_unavailable' }
  }
  return unavailableCause ?? { reason: currentFactory ? 'provider_unhealthy' : 'unknown' }
}

/** Reject per call when unavailable so runtime startup still succeeds and capability is hidden. */
export function createRuntimeBrowserCommands(
  host: RuntimeBrowserCommandHost
): RuntimeBrowserCommands {
  if (currentFactory) {
    return currentFactory(host)
  }
  return new Proxy({} as RuntimeBrowserCommands, {
    get: (_target, property) => {
      if (property === 'then') {
        // Avoid treating the proxy as a thenable when awaited.
        return undefined
      }
      if (property === 'browserTabClose') {
        // Stale client-hosted tabs remain closeable even without an engine.
        return (params: Parameters<RuntimeBrowserCommands['browserTabClose']>[0]) =>
          closeBrowserPageWithoutEngine(host, params ?? {}, browserUnavailableError)
      }
      return () => {
        throw browserUnavailableError()
      }
    }
  })
}

export function browserUnavailableError(): BrowserError {
  const { reason } = runtimeBrowserUnavailableCause()
  if (reason === 'disabled') {
    return new BrowserError(BROWSER_UNAVAILABLE_ERROR_CODE, browserUnavailableMessage('disabled'), {
      reason: 'disabled'
    })
  }
  return new BrowserError(
    BROWSER_UNAVAILABLE_ERROR_CODE,
    'Browser automation is unavailable on this host.',
    reason === 'unconfigured' || reason === 'driver_missing' ? { reason } : undefined
  )
}

/** Requires an available desktop extension provider; headless and remote browser providers are unsupported. */
export function runtimeBrowserPagePromptAnswer() {
  return currentOptions.answerPagePrompt
}

export function getRuntimeBrowserExtensions(): NonNullable<
  RuntimeBrowserCommandsFactoryOptions['extensions']
> {
  if (
    !runtimeBrowserCommandsFactoryIsAvailable() ||
    currentOptions.headless ||
    !currentOptions.extensions
  ) {
    throw new BrowserError(
      'browser_unavailable',
      'Browser extension management requires the Orca desktop on this host; it is unavailable in headless or remote browser providers.'
    )
  }
  return currentOptions.extensions
}
