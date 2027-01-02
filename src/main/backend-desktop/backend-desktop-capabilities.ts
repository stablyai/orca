import { mistralVibeAnalyticsHomes } from '../runtime/agent-session/environment/mistral-vibe-usage-homes'
import { HOSTED_BROWSER_EVENT } from '#shared/backend/backend-hosted-browser'
import { hostedBrowserEvent } from './backend-hosted-browser'
import type { AgentSessionResumeTrigger } from '#shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  BrowserWindow,
  type IpcMainInvokeEvent,
  type UtilityProcess,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { SERVER_EVENT } from '#shared/backend/backend-server-calls'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { BoundedMap } from '#shared/collections/bounded-map'
import { MAX_MEMORY_CLOUD_SESSIONS } from '#shared/orca-profiles/orca-profiles'
import { pathToFileURL } from 'node:url'
import { agentTokenUsageDailySchema } from '#shared/telemetry/schemas/telemetry-agent-token-usage-schema'
import { claudeProfileTranscriptDirs } from '../claude-usage/transcript-file-discovery'
import { managedOpenCodeAccountDataDirs } from '../opencode/accounts/opencode-managed-account-data-dirs'
import { readUsageWorktreeCatalog } from '../usage/worktree-attribution/usage-worktree-metadata'
import { isTelemetryEnabled } from '../telemetry/client'
import { captureAgentTokenUsageDaily } from '../telemetry/agent-token-usage-capture'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'
import { windowOfSender } from '../window/app-window-registry'
import { desktopRendererHtmlPath } from '../window/desktop-bundle-paths'
import { isRendererDocumentNavigation } from '../window/security/renderer-document-navigation'
import {
  DESKTOP_SECRETS_MEMORY_METHOD,
  DesktopSecretsMemoryParamsSchema,
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_STATUS_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD
} from '#shared/backend/desktop-secrets-contract'
import {
  BACKEND_BROWSER_COMMAND,
  BACKEND_BROWSER_GRAB,
  BACKEND_BROWSER_STREAM,
  BACKEND_BROWSER_ANSWER,
  BACKEND_HEAVY_WORKER_METHOD,
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD
} from '#shared/backend/backend-runtime-contract'
import {
  DESKTOP_JIRA_HTTP_FETCH_METHOD,
  DESKTOP_USAGE_READING_METHOD,
  DESKTOP_TELEMETRY_HTTP_FETCH_METHOD
} from '#shared/backend/desktop-http-contract'
import { DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD } from '#shared/backend/backend-telemetry-ipc-channels'
import { createDesktopSecretsHost, type DesktopSecretsHost } from '../host/desktop-secrets-host'
import {
  beginSavedProxyWaitForBackendRun,
  relayDesktopHttpFetch,
  relayTelemetryHttpFetch
} from '../host/desktop-http-relay'
import type {
  BackendConnectionPurpose,
  BackendDocumentRole,
  BackendDocumentWindowKind,
  BackendStartupProgressMessage
} from '#shared/backend/backend-service-contract'

/** The trusted renderer page this document is, or null when it may not hold a backend port. */
export function backendDocumentRole(contents: WebContents): BackendDocumentRole | null {
  if (
    contents.isDestroyed() ||
    contents.getType() !== 'window' ||
    !BrowserWindow.fromWebContents(contents)
  ) {
    return null
  }
  const url = contents.getURL()
  const roots = process.env.ELECTRON_RENDERER_URL
    ? [process.env.ELECTRON_RENDERER_URL]
    : ['index.html', 'space.html', 'popout.html'].map(
        (name) => pathToFileURL(desktopRendererHtmlPath(name)).href
      )
  if (!roots.some((root) => isRendererDocumentNavigation(root, url))) {
    return null
  }
  const page = new URL(url).pathname.split('/').at(-1)
  return page === 'space.html' ? 'space' : page === 'popout.html' ? 'popout' : 'main'
}

export function listBackendWindows(trustedOnly: boolean): WebContents[] {
  if (typeof BrowserWindow.getAllWindows !== 'function') {
    return []
  }
  return BrowserWindow.getAllWindows()
    .map((win) => (win.isDestroyed() ? null : win.webContents))
    .filter(
      (c): c is WebContents =>
        c !== null && !c.isDestroyed() && (!trustedOnly || backendDocumentRole(c) !== null)
    )
}

// The app outlives its individual runtime control ports.
const sessionSecrets = new BoundedMap<string, string>({ maxEntries: MAX_MEMORY_CLOUD_SESSIONS })

export function createBackendDesktopCapabilities(
  store: UsageWorktreeSource | null,
  secretsHost: DesktopSecretsHost = createDesktopSecretsHost(),
  onRuntimeControl?: (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>,
  heavyWorkers?: { handle(params: unknown): string | null },
  browserControl?: () => BackendPortRpc,
  speech?: (params: unknown) => Promise<number | null>
): (
  method: string,
  params: unknown,
  signal: AbortSignal,
  connection: AbortSignal
) => Promise<unknown> {
  if (onRuntimeControl) {
    beginSavedProxyWaitForBackendRun()
  }
  return async (method, params, signal, connection) => {
    if (method === HOSTED_BROWSER_EVENT && browserControl) {
      return hostedBrowserEvent(params)
    }
    if (method === 'speech.process' && speech) {
      return speech(params)
    }
    if (method === BACKEND_HEAVY_WORKER_METHOD && heavyWorkers) {
      return heavyWorkers.handle(params)
    }
    if (
      (method === SERVER_EVENT ||
        method === BACKEND_RUNTIME_STREAM_EVENT_METHOD ||
        method === BACKEND_RUNTIME_CORE_IPC_HOST_METHOD) &&
      onRuntimeControl
    ) {
      return onRuntimeControl(method, params, signal)
    }
    if (
      onRuntimeControl &&
      (method === BACKEND_BROWSER_STREAM ||
        method === BACKEND_BROWSER_GRAB ||
        method === BACKEND_BROWSER_COMMAND ||
        method === BACKEND_BROWSER_ANSWER)
    ) {
      const { handleBrowserCommand } = await import('./backend-browser-command-handler')
      return handleBrowserCommand(
        params,
        signal,
        connection,
        async () => (await import('./backend-browser-command-host')).loadDesktopBrowserCommands(),
        browserControl?.()
      )
    }
    if (method === 'usage.catalog') {
      if (!store) {
        throw new Error('Usage catalog is owned by the backend runtime.')
      }
      return readUsageWorktreeCatalog(store)
    }
    if (method === 'usage.claudeProfileDirs') {
      return claudeProfileTranscriptDirs()
    }
    if (method === 'usage.mistralVibeHomes') {
      return mistralVibeAnalyticsHomes()
    }
    if (method === 'usage.openCodeAccountDataDirs') {
      return managedOpenCodeAccountDataDirs()
    }
    if (method === 'usage.telemetry.enabled') {
      return isTelemetryEnabled()
    }
    if (method === 'usage.telemetry.captureDaily') {
      return captureAgentTokenUsageDaily(agentTokenUsageDailySchema.parse(params))
    }
    if (method === DESKTOP_USAGE_READING_METHOD) {
      const { readCookieLimits } = await import('../host/desktop-cookie-limits')
      return readCookieLimits(params, signal)
    }
    if (method === DESKTOP_JIRA_HTTP_FETCH_METHOD) {
      return relayDesktopHttpFetch(params, signal)
    }
    if (method === DESKTOP_TELEMETRY_HTTP_FETCH_METHOD) {
      return relayTelemetryHttpFetch(params, signal)
    }
    if (method === DESKTOP_TELEMETRY_HAS_BROWSER_EXTENSIONS_METHOD) {
      const { getBrowserExtensionInstallStore } =
        await import('../browser/extensions/installation/browser-extension-install-store')
      return getBrowserExtensionInstallStore().list().length > 0
    }
    if (method === DESKTOP_SECRETS_STATUS_METHOD) {
      const status = await secretsHost.status()
      return onRuntimeControl && status.electronSyncAvailable && sessionSecrets.size
        ? { ...status, sessionKeys: sessionSecrets.keys() }
        : status
    }
    if (method === DESKTOP_SECRETS_MEMORY_METHOD && onRuntimeControl) {
      const request = DesktopSecretsMemoryParamsSchema.parse(params)
      switch (request.op) {
        case 'read':
          return sessionSecrets.get(request.key) ?? null
        case 'publish':
          // Cached reads do not cross the port. Replay their order before admitting a new key.
          for (const key of request.recent ?? []) {
            sessionSecrets.get(key)
          }
          sessionSecrets.set(request.key, request.value)
          return null
        case 'delete':
          sessionSecrets.delete(request.key)
          return null
      }
    }
    if (method === DESKTOP_SECRETS_SEAL_METHOD) {
      return secretsHost.seal(params)
    }
    if (method === DESKTOP_SECRETS_UNSEAL_METHOD) {
      return secretsHost.unseal(params)
    }
    throw new Error('This desktop capability is not supported.')
  }
}

/** Validates a renderer's port request; only a trusted page's main frame may hold a backend port. */
export function admitBackendPortRequest(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  token: unknown,
  purpose: unknown
): {
  sender: WebContents
  senderFrame: WebFrameMain
  role: BackendDocumentRole
  kind: BackendDocumentWindowKind
  windowId: number
  webContentsId: number
  windowKey: string
  trust: 'full' | 'companion'
  isRegistered(): boolean
  token: string
  purpose: BackendConnectionPurpose
} {
  if (
    typeof token !== 'string' ||
    !/^[0-9a-f-]{36}$/i.test(token) ||
    (purpose !== 'demand' && purpose !== 'recovery')
  ) {
    throw new Error('Invalid backend connection request.')
  }
  const { sender, senderFrame } = event
  const role = senderFrame && senderFrame === sender.mainFrame && backendDocumentRole(sender)
  const entry = role && windowOfSender(sender)
  const windowId = entry ? entry.window.id : undefined
  if (
    !senderFrame ||
    !role ||
    !entry ||
    entry.window.webContents !== sender ||
    typeof windowId !== 'number' ||
    !Number.isInteger(windowId) ||
    windowId <= 0 ||
    role !== (entry.trust === 'full' ? 'main' : entry.kind === 'space' ? 'space' : 'popout')
  ) {
    throw new Error('This document cannot connect to Orca.')
  }
  const { kind, webContentsId, windowKey, trust } = entry
  return {
    sender,
    senderFrame,
    role,
    kind,
    windowId,
    token,
    purpose,
    webContentsId,
    windowKey,
    trust,
    isRegistered: () =>
      windowOfSender(sender) === entry &&
      entry.window.id === windowId &&
      backendDocumentRole(sender) === role
  }
}

export const BACKEND_IDLE_STOP_MS = 2 * 60_000

/** Schedules one-shot idle teardown when no renderer documents or control calls remain. */
export class BackendIdleStopTimer {
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly delayMs = BACKEND_IDLE_STOP_MS) {}

  schedule(onIdle: () => void): void {
    this.clear()
    this.timer = setTimeout(() => {
      this.timer = undefined
      onIdle()
    }, this.delayMs)
    this.timer.unref?.()
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}

/** Signals explicit stop, closes control/owner-watch channels, and kills the backend child if it does not exit in time. */
export async function stopBackendUtilityChild(args: {
  child: UtilityProcess | null
  control: { close(): void } | null
  closeOwnerWatch?: (() => void) | null
  exited: Promise<void>
  isCurrentChild: (child: UtilityProcess) => boolean
  deadlineMs: number
  reason: AgentSessionResumeTrigger
}): Promise<void> {
  if (!args.child) {
    return
  }
  const child = args.child
  const deadline = setTimeout(() => {
    if (args.isCurrentChild(child)) {
      args.closeOwnerWatch?.()
      args.control?.close()
      try {
        child.kill()
      } catch {}
      if (child.pid !== undefined) {
        forceKillBackendPid(child.pid)
      }
    }
  }, args.deadlineMs)
  deadline.unref?.()
  let postedStop = false
  try {
    child.postMessage({ type: 'stop', reason: args.reason })
    postedStop = true
  } catch {}
  // Keep control and owner-watch open after explicit stop so backend shutdown cleanups can finish cleanly.
  if (!postedStop) {
    args.closeOwnerWatch?.()
    args.control?.close()
  }
  try {
    await args.exited
  } finally {
    clearTimeout(deadline)
    args.closeOwnerWatch?.()
    args.control?.close()
  }
}

export function isBackendProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH')
  }
}

export function forceKillBackendPid(pid: number): void {
  if (process.platform !== 'win32') {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

export function terminateBackendChild(
  child: UtilityProcess,
  control: { close(): void } | null
): void {
  control?.close()
  try {
    child.kill()
  } catch {}
}

export type BackendChildMessage = {
  type?: string
  protocol?: number
  capabilities?: string[]
  incarnation?: string
  stage?: string
  errorCode?: string
}

export function isBackendReadyMessage(
  message: BackendChildMessage,
  requiredCapabilities: readonly string[] = ['usage']
): message is BackendChildMessage & { incarnation: string } {
  return (
    message.type === 'ready' &&
    message.protocol === 1 &&
    requiredCapabilities.every((capability) =>
      Boolean(message.capabilities?.includes(capability))
    ) &&
    typeof message.incarnation === 'string'
  )
}

export function isBackendStartupProgressMessage(
  m: BackendChildMessage
): m is BackendStartupProgressMessage {
  return m.type === 'startup-progress' && Boolean(m.incarnation) && Boolean(m.stage)
}
