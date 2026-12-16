import {
  BrowserWindow,
  type IpcMainInvokeEvent,
  type MessagePortMain,
  type UtilityProcess,
  type WebContents,
  type WebFrameMain
} from 'electron'
import { pathToFileURL } from 'node:url'
import { BackendPortRpc, type BackendChannelLimits } from '../../shared/backend/backend-port-rpc'
import { backendMessagePort } from '../backend/backend-message-port'
import { agentTokenUsageDailySchema } from '../../shared/telemetry/schemas/telemetry-agent-token-usage-schema'
import {
  claudeProfileTranscriptDirs,
  claudeProfileTranscriptSources
} from '../claude-usage/transcript-file-discovery'
import { openCodeUsageAccountRoots } from '../opencode-usage/opencode-usage-account-roots'
import { managedOpenCodeAccountDataDirs } from '../opencode/accounts/opencode-managed-account-data-dirs'
import { readUsageWorktreeCatalog } from '../usage/worktree-attribution/usage-worktree-metadata'
import { isTelemetryEnabled } from '../telemetry/client'
import { captureAgentTokenUsageDaily } from '../telemetry/agent-token-usage-capture'
import type { UsageWorktreeSource } from '../usage/worktree-attribution/usage-worktree-metadata'
import { windowOfSender } from '../window/app-window-registry'
import { desktopRendererHtmlPath } from '../window/desktop-bundle-paths'
import { isRendererDocumentNavigation } from '../window/security/renderer-document-navigation'
import {
  DESKTOP_SECRETS_SEAL_METHOD,
  DESKTOP_SECRETS_STATUS_METHOD,
  DESKTOP_SECRETS_UNSEAL_METHOD
} from '../../shared/backend/desktop-secrets-contract'
import {
  BACKEND_RUNTIME_CORE_IPC_HOST_METHOD,
  BACKEND_RUNTIME_STREAM_EVENT_METHOD
} from '../../shared/backend/backend-runtime-contract'
import { DESKTOP_JIRA_HTTP_FETCH_METHOD } from '../../shared/backend/desktop-http-contract'
import { createDesktopSecretsHost, type DesktopSecretsHost } from '../host/desktop-secrets-host'
import { relayDesktopHttpFetch } from '../host/desktop-http-relay'
import type {
  BackendConnectionPurpose,
  BackendDocumentRole,
  BackendStartupProgressMessage
} from '../../shared/backend/backend-service-contract'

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

export function createBackendDesktopCapabilities(
  store: UsageWorktreeSource | null,
  secretsHost: DesktopSecretsHost = createDesktopSecretsHost(),
  onRuntimeControl?: (method: string, params: unknown) => Promise<unknown>
): (method: string, params: unknown, signal: AbortSignal) => Promise<unknown> {
  return async (method, params, signal) => {
    if (
      (method === BACKEND_RUNTIME_STREAM_EVENT_METHOD ||
        method === BACKEND_RUNTIME_CORE_IPC_HOST_METHOD) &&
      onRuntimeControl
    ) {
      return onRuntimeControl(method, params)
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
    if (method === 'usage.openCodeAccountDataDirs') {
      return managedOpenCodeAccountDataDirs()
    }
    if (method === 'usage.accountRoots' && params === 'claude') {
      return claudeProfileTranscriptSources()
    }
    if (method === 'usage.accountRoots' && params === 'opencode') {
      return openCodeUsageAccountRoots()
    }
    if (method === 'usage.telemetry.enabled') {
      return isTelemetryEnabled()
    }
    if (method === 'usage.telemetry.captureDaily') {
      return captureAgentTokenUsageDaily(agentTokenUsageDailySchema.parse(params))
    }
    if (method === DESKTOP_JIRA_HTTP_FETCH_METHOD) {
      return relayDesktopHttpFetch(params, signal)
    }
    if (method === DESKTOP_SECRETS_STATUS_METHOD) {
      return secretsHost.status()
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
  if (
    !senderFrame ||
    !role ||
    !entry ||
    entry.window.webContents !== sender ||
    role !== (entry.trust === 'full' ? 'main' : entry.kind === 'space' ? 'space' : 'popout')
  ) {
    throw new Error('This document cannot connect to Orca.')
  }
  const { webContentsId, windowKey, trust } = entry
  return {
    sender,
    senderFrame,
    role,
    token,
    purpose,
    webContentsId,
    windowKey,
    trust,
    isRegistered: () => windowOfSender(sender) === entry && backendDocumentRole(sender) === role
  }
}

/** In-flight RPC stall timeout; no timer runs while the backend is idle. */
export const BACKEND_RPC_STALL_TIMEOUT_MS = 30_000

export type BackendSupervisorOptions = {
  rpcLimits?: BackendChannelLimits
  stallTimeoutMs?: number
  probeTimeoutMs?: number
}

export function createBackendControlRpc(
  port: MessagePortMain,
  store: UsageWorktreeSource,
  options: BackendSupervisorOptions | undefined,
  onStall: () => void
): BackendPortRpc {
  return new BackendPortRpc(
    backendMessagePort(port),
    'desktop',
    createBackendDesktopCapabilities(store),
    undefined,
    undefined,
    {
      limits: options?.rpcLimits,
      stallTimeoutMs: options?.stallTimeoutMs ?? BACKEND_RPC_STALL_TIMEOUT_MS,
      probeTimeoutMs: options?.probeTimeoutMs,
      onStall
    }
  )
}

export { BackendIdleStopTimer, BACKEND_IDLE_STOP_MS } from './backend-idle-stop-timer'

/** Cleanly closes the control RPC channel and kills the backend child if it does not exit in time. */
export async function stopBackendUtilityChild(args: {
  child: UtilityProcess | null
  control: { close(): void } | null
  exited: Promise<void>
  isCurrentChild: (child: UtilityProcess) => boolean
  deadlineMs: number
}): Promise<void> {
  if (!args.child) {
    return
  }
  const child = args.child
  const deadline = setTimeout(() => {
    if (args.isCurrentChild(child)) {
      try {
        child.kill()
      } catch {}
      if (child.pid !== undefined) {
        forceKillBackendPid(child.pid)
      }
    }
  }, args.deadlineMs)
  args.control?.close()
  await args.exited
  clearTimeout(deadline)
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
