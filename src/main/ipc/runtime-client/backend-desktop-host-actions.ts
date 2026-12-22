import { app, BrowserWindow, shell, webContents } from 'electron'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_WSL_DISTRO_RUNNING_NOTIFY_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import { BACKEND_FILESYSTEM_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import {
  isCatalogBroadcast,
  type BackendRuntimeCoreIpcHostParams,
  type JiraImageGrantSnapshot
} from '../../../shared/backend/backend-runtime-contract'
import type { BackendWindowHostAction } from '../../../shared/backend/backend-window-host-contract'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { applySavedProxySettings } from '../../host/desktop-http-relay'
import { electronPRRefreshRenderer } from '../../host/electron-pr-refresh-renderer'
import { reportProfileStateSaveDelay } from '../../startup/profile-startup/profile-state-save-delay'
import { sendToAllFullWindows, sendToSenderWindow } from '../../window/app-window-routing'
import { broadcastWhenWslDistroRunning } from '../preflight/preflight-wsl-refusal-retry'
import {
  broadcastWhenRegisteredWslDistroRuns,
  pruneUnwantedReasks,
  setWslDistroRunningBeforeBroadcast,
  withoutWslDistroRunningBeforeBroadcast
} from '../preflight/wsl-renderer-reask-deferrals'
import { disposeWslDeferredRunningRecheck } from '../../wsl/discovery/wsl-deferred-running-recheck'
import {
  hasWslDistroWorkDeferred,
  noteWslDistrosRunning
} from '../../wsl/discovery/wsl-distro-deferred-work'
import {
  broadcastGitHubWorkItemMutation,
  parseGitHubWorkItemMutation
} from '../source-control/github-work-item-mutation-events'
import { routeAgentStatusHostSend } from './backend-agent-status-routing'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type DesktopWindowHostActionHandler = (action: BackendWindowHostAction) => Promise<unknown>
export type DesktopSettingsSnapshotHandler = (settings: Readonly<GlobalSettings>) => void
export type DesktopUiStateChangedHandler = (ui: unknown) => void

let windowHostActionHandler: DesktopWindowHostActionHandler | null = null
let settingsSnapshotHandler: DesktopSettingsSnapshotHandler | null = null
let uiStateChangedHandler: DesktopUiStateChangedHandler | null = null

const SENDER_ONLY_HOST_SEND_CHANNELS = new Set<string>([
  'ownership:createdElsewhere',
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress',
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS
])

export function setDesktopWindowHostActionHandler(
  handler: DesktopWindowHostActionHandler | null
): void {
  windowHostActionHandler = handler
}

export function setDesktopSettingsSnapshotHandler(
  handler: DesktopSettingsSnapshotHandler | null
): void {
  settingsSnapshotHandler = handler
}

export function setDesktopUiStateChangedHandler(
  handler: DesktopUiStateChangedHandler | null
): void {
  uiStateChangedHandler = handler
}

export function maybeBroadcastWslRetry(result: unknown, arg: unknown, key: string): void {
  if (
    typeof result === 'object' &&
    result !== null &&
    'refusedWslDistro' in result &&
    typeof result.refusedWslDistro === 'string' &&
    typeof arg === 'object' &&
    arg !== null &&
    'repoId' in arg &&
    typeof arg.repoId === 'string' &&
    arg.repoId
  ) {
    broadcastWhenWslDistroRunning(result.refusedWslDistro, `${key}:${arg.repoId}`)
  }
}

/** Re-checks stopped WSL distros on focus and relays drained waits to the backend before broadcasts. */
export function installBackendWslFocusRecheck(
  isQuitting: () => boolean,
  backend?: Pick<BackendRuntimeControlClient, 'callRuntimeControl'>
): () => void {
  if (backend) {
    setWslDistroRunningBeforeBroadcast((distro) => {
      if (isQuitting()) {
        return
      }
      void backend
        .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
          channel: BACKEND_WSL_DISTRO_RUNNING_NOTIFY_CHANNEL,
          senderId: 0,
          args: [distro]
        })
        .catch(() => {})
    })
  }
  let focusRecheck: (() => Promise<void>) | undefined
  let loading: Promise<() => Promise<void>> | undefined
  const onFocus = (): void => {
    if (isQuitting() || !hasWslDistroWorkDeferred(['renderer-reask:'])) {
      return
    }
    if (focusRecheck) {
      void focusRecheck().catch(() => {})
      return
    }
    loading ??= import('../../wsl/host-lifecycle/wsl-stopped-distro-recheck')
      .then(({ createWslFocusRecheck, recheckStoppedWslDistros }) => {
        focusRecheck = createWslFocusRecheck(recheckStoppedWslDistros, {
          pruneReadWaits: pruneUnwantedReasks
        })
        return focusRecheck
      })
      .finally(() => {
        loading = undefined
      })
    void loading.then((run) => (!isQuitting() ? run() : undefined)).catch(() => {})
  }
  app.on('browser-window-focus', onFocus)
  return () => {
    if (backend) {
      setWslDistroRunningBeforeBroadcast(null)
    }
    app.off('browser-window-focus', onFocus)
    disposeWslDeferredRunningRecheck()
  }
}

export async function handleDesktopHostAction(
  parsed: Exclude<BackendRuntimeCoreIpcHostParams, { op: 'send' }>,
  onJiraGrants?: (grants: JiraImageGrantSnapshot[]) => void,
  isQuitting?: () => boolean
): Promise<unknown> {
  if (parsed.op === 'window') {
    return windowHostActionHandler ? windowHostActionHandler(parsed.action) : null
  }
  if (parsed.op === 'wslDistroReask') {
    if (isQuitting?.()) {
      return null
    }
    await broadcastWhenRegisteredWslDistroRuns(parsed.distro, parsed.key)
    return null
  }
  if (parsed.op === 'wslDistroWoken') {
    if (!isQuitting?.()) {
      withoutWslDistroRunningBeforeBroadcast(() => noteWslDistrosRunning([parsed.distro]))
    }
    return null
  }
  if (parsed.op === 'trash') {
    await shell.trashItem(parsed.path)
    return null
  }
  if (parsed.op === 'jiraGrant') {
    onJiraGrants?.(parsed.grants)
    return null
  }
  if (parsed.op === 'settingsSnapshot') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend pushes its GlobalSettings snapshot over the private control channel.
    settingsSnapshotHandler?.(parsed.settings as unknown as Readonly<GlobalSettings>)
    return null
  }
  if (parsed.op === 'profileSaveDelay') {
    reportProfileStateSaveDelay(parsed.delayed)
    return null
  }
  await applySavedProxySettings(parsed)
  return null
}

/** Routes backend `runtime-ipc.host` `op: 'send'` pushes to main-owned windows. */
export function routeBackendHostSend(
  parsed: Extract<BackendRuntimeCoreIpcHostParams, { op: 'send' }>,
  options: {
    broadcastToWindows: (channel: string, args: unknown[]) => void
    noteAiVaultScanProgress: (scanKey: string, active: boolean) => void
    translatePRRefreshEvent: (rawEvent: unknown) => unknown
  }
): void {
  if (parsed.channel === 'gh:prRefreshEvent') {
    electronPRRefreshRenderer.sendToTrustedUI(
      parsed.channel,
      options.translatePRRefreshEvent(parsed.args[0])
    )
    return
  }
  if (parsed.channel === 'gh:workItemMutated') {
    const mutation = parseGitHubWorkItemMutation(parsed.args[0])
    if (mutation) {
      broadcastGitHubWorkItemMutation(mutation, parsed.senderId ?? undefined)
    }
    return
  }
  if (parsed.channel === 'settings:changed') {
    for (const window of BrowserWindow.getAllWindows()) {
      const isOrigin = parsed.senderId !== null && window.webContents.id === parsed.senderId
      if (!window.isDestroyed() && !isOrigin) {
        sendToSenderWindow(window.webContents, parsed.channel, ...parsed.args)
      }
    }
    return
  }
  if (parsed.channel === 'ui:stateChanged') {
    if (uiStateChangedHandler) {
      uiStateChangedHandler(parsed.args[0])
    } else {
      options.broadcastToWindows(parsed.channel, parsed.args)
    }
    return
  }
  if (isCatalogBroadcast(parsed.channel)) {
    sendToAllFullWindows(parsed.channel, ...parsed.args)
    return
  }
  if (routeAgentStatusHostSend(parsed.channel, parsed.args)) {
    return
  }
  if (parsed.channel === 'aiVault:scanProgress') {
    const update = parsed.args[0]
    if (
      typeof update === 'object' &&
      update !== null &&
      'scanKey' in update &&
      typeof update.scanKey === 'string' &&
      'progress' in update
    ) {
      options.noteAiVaultScanProgress(update.scanKey, update.progress !== null)
    }
  }
  if (parsed.senderId !== null) {
    const target = webContents.fromId(parsed.senderId)
    if (target) {
      sendToSenderWindow(target, parsed.channel, ...parsed.args)
    }
  } else if (!SENDER_ONLY_HOST_SEND_CHANNELS.has(parsed.channel)) {
    options.broadcastToWindows(parsed.channel, parsed.args)
  }
}
