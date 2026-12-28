import { WSL_HOST_PUSH_CHANNELS } from '#shared/backend/backend-wsl-ipc-channels'
import {
  oncePerDistro,
  WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL
} from '#shared/remote-runtime/wsl-hosts/wsl-orcad-account-notice'
import type { BackendSupervisor } from '../../backend-desktop/backend-supervisor'
import { runAfterFirstAppWindowPaint } from '../../startup/main-window/first-window-deferral'
import { mainProcessState as state } from '../../startup/main-process-state'
import { retainBackendSshHolds } from '../../backend-desktop/backend-ssh-holds'
import { BACKEND_SSH_HOST_SEND_CHANNELS } from '#shared/backend/backend-ssh-ipc-channels'
import { app, BrowserWindow, powerMonitor, shell, webContents } from 'electron'
import { CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL } from '#shared/agent-accounts/codex/codex-auth-errors'
import {
  RATE_LIMIT_UPDATE_CHANNEL,
  RATE_LIMIT_USAGE_UPDATE_CHANNEL
} from '#shared/backend/backend-limits-ipc-channels'
import {
  BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD,
  BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL,
  BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL,
  BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
  BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL
} from '../../../shared/backend/backend-control-lane'
import { BACKEND_FILESYSTEM_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import { BACKEND_NOTEBOOK_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-notebook-ipc-channels'
import {
  isCatalogBroadcast,
  type BackendRuntimeCoreIpcHostParams,
  type JiraImageGrantSnapshot
} from '../../../shared/backend/backend-runtime-contract'
import type { BackendWindowHostAction } from '../../../shared/backend/backend-window-host-contract'
import {
  BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS,
  lookupWindowRelayChannel
} from '#shared/backend/backend-window-relay-channels'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'
import { applySavedProxySettings } from '../../host/desktop-http-relay'
import { electronPRRefreshRenderer } from '../../host/electron-pr-refresh-renderer'
import { hasShownVisibleWindow } from '../../host/full-window-broadcast-port'
import { subscribeSystemPowerLifecycle } from '../../power/system-power-lifecycle'
import { reportProfileStateSaveDelay } from '../../startup/profile-startup/profile-state-save-delay'
import { focusExistingMainWindow } from '../../window/activation/focus-existing-window'
import { appWindowByKey, windowOfSender } from '../../window/app-window-registry'
import {
  sendToAllFullWindows,
  sendToMainWindow,
  sendToSenderWindow
} from '../../window/app-window-routing'
import {
  onWslHostsNewWorkChanged,
  wslHostsAcceptNewWork
} from '../../wsl/host-lifecycle/wsl-host-gate'
import { onWslDistroLaunchSignal } from '../../wsl/discovery/wsl-distro-launch-signal'
import { openAccountSignInLink } from '../accounts/account-sign-in-link-opener'
import {
  broadcastGitHubWorkItemMutation,
  parseGitHubWorkItemMutation
} from '../source-control/github-work-item-mutation-events'
import { routeAgentStatusHostSend } from './backend-agent-status-routing'
import type { BackendRuntimeControlClient } from './backend-runtime-forwarding'

export type DesktopWindowHostActionHandler = (
  action: BackendWindowHostAction,
  signal?: AbortSignal
) => Promise<unknown>
export type DesktopSettingsSnapshotHandler = (settings: Readonly<GlobalSettings>) => void
export type DesktopUiStateChangedHandler = (ui: unknown) => void

let windowHostActionHandler: DesktopWindowHostActionHandler | null = null
let settingsSnapshotHandler: DesktopSettingsSnapshotHandler | null = null
let uiStateChangedHandler: DesktopUiStateChangedHandler | null = null

const notifyAccountNotApplied = oncePerDistro((distro) =>
  sendToAllFullWindows(WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL, { distro })
)

const SENDER_ONLY_HOST_SEND_CHANNELS = new Set<string>([
  'ownership:createdElsewhere',
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress',
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  ...BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  ...BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
])

function refusedWindowRelaySend(
  parsed: Extract<BackendRuntimeCoreIpcHostParams, { op: 'send' }>
): string | null {
  if (parsed.senderId === null) {
    return lookupWindowRelayChannel(parsed.channel)?.kind === 'new-broadcast'
      ? sendToAllFullWindows(parsed.channel, ...parsed.args) > 0
        ? null
        : 'no-full-window'
      : 'missing-sender'
  }
  const target = webContents.fromId(parsed.senderId)
  return !target
    ? 'missing-webcontents'
    : target.isDestroyed()
      ? 'destroyed-webcontents'
      : windowOfSender(target)?.trust !== 'full'
        ? 'non-full-window'
        : sendToSenderWindow(target, parsed.channel, ...parsed.args)
          ? null
          : 'send-failed'
}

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

/** Windows only: forwards window focus and main-side WSL launch signals to the backend. */
export function forwardWslSignalsToBackend(
  backend: Pick<
    BackendSupervisor,
    'callRuntimeControl' | 'getConnectionState' | 'onConnectionStateChanged'
  >,
  isQuitting: () => boolean
): () => void {
  if (process.platform !== 'win32') {
    return () => {}
  }
  const notify = (
    channel:
      | 'wsl:desktopState'
      | typeof BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL
      | typeof BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL,
    args: unknown[]
  ): void => {
    if (isQuitting()) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel,
        senderId: 0,
        args
      })
      .catch(() => {})
  }
  const awake = state.agentAwakeService
  let auto = awake?.getStatus().mode === 'auto'
  let painted = false
  let disposed = false
  const sync = (): void => {
    if (!disposed && backend.getConnectionState().connected) {
      notify('wsl:desktopState', [painted, auto, wslHostsAcceptNewWork()])
    }
  }
  const stopAwake = awake?.subscribe(({ mode }) => {
    if (auto !== (mode === 'auto')) {
      auto = mode === 'auto'
      sync()
    }
  })
  const stopPolicy = onWslHostsNewWorkChanged(sync)
  const stopConnection = backend.onConnectionStateChanged(sync)
  sync()
  runAfterFirstAppWindowPaint(() => {
    painted = true
    sync()
  }, 15_000)
  const onFocus = (): void => notify(BACKEND_WSL_WINDOW_FOCUSED_NOTIFY_CHANNEL, [])
  app.on('browser-window-focus', onFocus)
  const stopLaunch = onWslDistroLaunchSignal((distro) =>
    notify(BACKEND_WSL_DISTRO_LAUNCHED_NOTIFY_CHANNEL, [distro])
  )
  return () => {
    app.off('browser-window-focus', onFocus)
    disposed = true
    stopPolicy()
    stopAwake?.()
    stopConnection()
    stopLaunch()
  }
}

/** Forwards OS sleep and wake lifecycle transitions from Electron main to the desktop backend. */
export function forwardSystemPowerSignalsToBackend(
  backend: Pick<BackendRuntimeControlClient, 'callRuntimeControl'>,
  isQuitting: () => boolean
): () => void {
  const notify = (
    channel:
      | typeof BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL
      | typeof BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL
      | typeof BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL
  ): void => {
    if (isQuitting()) {
      return
    }
    void backend
      .callRuntimeControl(BACKEND_RUNTIME_CONTROL_NOTIFY_METHOD, {
        channel,
        senderId: 0,
        args: []
      })
      .catch(() => {})
  }
  let initialized = false
  const unsubscribe = subscribeSystemPowerLifecycle({
    onSuspend: () => notify(BACKEND_SYSTEM_SUSPEND_NOTIFY_CHANNEL),
    onResume: () => {
      if (initialized) {
        notify(BACKEND_SYSTEM_RESUME_NOTIFY_CHANNEL)
      }
    }
  })
  initialized = true
  const unlock = () => notify(BACKEND_SYSTEM_UNLOCK_NOTIFY_CHANNEL)
  powerMonitor.on('unlock-screen', unlock)
  return () => {
    powerMonitor.off('unlock-screen', unlock)
    unsubscribe()
  }
}

export async function handleDesktopHostAction(
  parsed: Exclude<BackendRuntimeCoreIpcHostParams, { op: 'send' }>,
  onJiraGrants?: (grants: JiraImageGrantSnapshot[]) => void,
  signal?: AbortSignal
): Promise<unknown> {
  if (signal?.aborted) {
    return null
  }
  if (parsed.op === 'window') {
    return windowHostActionHandler ? windowHostActionHandler(parsed.action, signal) : null
  }
  if (parsed.op === 'raiseWindow') {
    const win = appWindowByKey(parsed.windowKey)?.window
    if (win && !win.isDestroyed()) {
      focusExistingMainWindow({
        app,
        getWindow: () => win,
        canOpenWindow: () => false,
        openWindow: () => win
      })
    }
    return null
  }
  if (parsed.op === 'shownVisibleWindow') {
    return Boolean(await hasShownVisibleWindow())
  }
  if (parsed.op === 'sshHolds') {
    retainBackendSshHolds(parsed.value)
    return null
  }
  if (parsed.op === 'clearServerStorage') {
    const { retireServerStorage } =
      await import('../runtime-environments/catalog/runtime-environment-catalog-broadcast')
    retireServerStorage(parsed.environmentId, Promise.resolve())
    return null
  }
  if (parsed.op === 'clearSshBrowserStorage') {
    const { clearTargetBrowserStorage } = await import('../ssh/ssh-electron-desktop-host')
    await clearTargetBrowserStorage(parsed.targetId)
    return null
  }
  if (parsed.op === 'trash') {
    try {
      await shell.trashItem(parsed.path)
    } catch (error) {
      // BackendPortRpc serializes only message; preserve canonical ENOENT so repeat deletes stay idempotent.
      if (isENOENT(error) && !/\bENOENT: no such file or directory\b/.test(errorMessage(error))) {
        throw new Error(`ENOENT: no such file or directory, trashItem '${parsed.path}'`)
      }
      throw error
    }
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
  if (parsed.op === 'openAccountSignInLink') {
    openAccountSignInLink(parsed.provider, parsed.signInLink)
    return null
  }
  await applySavedProxySettings(parsed)
  return null
}

function routeWslHostSend(
  parsed: Extract<BackendRuntimeCoreIpcHostParams, { op: 'send' }>
): boolean {
  if (parsed.channel === WSL_ORCAD_ACCOUNT_NOT_APPLIED_CHANNEL) {
    const event = parsed.args[0]
    if (
      event &&
      typeof event === 'object' &&
      'distro' in event &&
      typeof event.distro === 'string'
    ) {
      notifyAccountNotApplied(event.distro)
    }
    return true
  }
  if (parsed.channel === 'wslHosts:awake') {
    const [id, statuses] = parsed.args
    if (typeof id === 'string' && Array.isArray(statuses)) {
      state.agentAwakeService?.setWslHostStatuses(id, statuses)
    }
    return true
  }
  return false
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
  if (parsed.channel === 'settings:file-status-changed') {
    options.broadcastToWindows(parsed.channel, parsed.args)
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
  if (routeWslHostSend(parsed)) {
    return
  }
  if (
    WSL_HOST_PUSH_CHANNELS.some((channel) => channel === parsed.channel) ||
    isCatalogBroadcast(parsed.channel) ||
    BACKEND_SSH_HOST_SEND_CHANNELS.some((channel) => channel === parsed.channel) ||
    parsed.channel === CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL ||
    parsed.channel === RATE_LIMIT_UPDATE_CHANNEL
  ) {
    sendToAllFullWindows(parsed.channel, ...parsed.args)
    return
  }
  if (parsed.channel === RATE_LIMIT_USAGE_UPDATE_CHANNEL) {
    sendToMainWindow(parsed.channel, ...parsed.args)
    return
  }

  const relayKind = lookupWindowRelayChannel(parsed.channel)?.kind
  if (relayKind === 'new-broadcast' || relayKind === 'window') {
    const reason = refusedWindowRelaySend(parsed)
    if (reason) {
      throw new Error(reason)
    }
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
