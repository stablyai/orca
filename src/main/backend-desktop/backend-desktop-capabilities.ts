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
import { desktopRendererHtmlPath } from '../window/desktop-bundle-paths'
import { isRendererDocumentNavigation } from '../window/security/renderer-document-navigation'
import type {
  BackendConnectionPurpose,
  BackendDocumentRole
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

export function createBackendDesktopCapabilities(
  store: UsageWorktreeSource
): (method: string, params: unknown) => Promise<unknown> {
  return async (method, params) => {
    if (method === 'usage.catalog') {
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
  if (!senderFrame || !role) {
    throw new Error('This document cannot connect to Orca.')
  }
  return { sender, senderFrame, role, token, purpose }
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
      child.kill()
    }
  }, args.deadlineMs)
  args.control?.close()
  await args.exited
  clearTimeout(deadline)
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
}

export function isBackendReadyMessage(
  message: BackendChildMessage
): message is BackendChildMessage & { incarnation: string } {
  return (
    message.type === 'ready' &&
    message.protocol === 1 &&
    Boolean(message.capabilities?.includes('usage')) &&
    typeof message.incarnation === 'string'
  )
}
