import { noteMoveMessage, handleMoveWindowAction } from './backend-wsl-move-windows'
import { WSL_HOST_PUSH_CHANNELS } from '#shared/backend/backend-wsl-ipc-channels'
import { routeWslHostSend } from './backend-host-signals'
import {
  setInstalledBunAotRuntimePath,
  setBunAotHelpersHeld
} from '#shared/runtime/desktop-bun-aot-runtime'
import { readDesktopMetrics } from './backend-resource-view'
import { BACKEND_EMULATOR_PUSHES } from '#shared/backend/backend-emulator-ipc-channels'
import { acceptSavedBrowserTabs } from '../../browser/extensions/tabs-and-windows/backend-saved-browser-tabs'
import { retainBackendSshHolds } from '../../backend-desktop/backend-ssh-holds'
import { BACKEND_SSH_HOST_SEND_CHANNELS } from '#shared/backend/backend-ssh-ipc-channels'
import { app, BrowserWindow, session, shell, webContents } from 'electron'
import { CODEX_PENDING_LOGIN_URL_CHANGED_CHANNEL } from '#shared/agent-accounts/codex/codex-auth-errors'
import {
  publishPairingNotification,
  publishUnpairedDeviceAuthFailure
} from '../register-lazy-mobile-handlers'
import { publishDesktopRelayStatus } from '../../startup/cloud-startup/main-process-relay-status'
import {
  requestBackgroundWindowOpen,
  requestMobilePairingUiOpen
} from '../../window/activation/background-window-open'
import {
  RATE_LIMIT_UPDATE_CHANNEL,
  RATE_LIMIT_USAGE_UPDATE_CHANNEL
} from '#shared/backend/backend-limits-ipc-channels'
import { BACKEND_FILESYSTEM_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-filesystem-ipc-channels'
import { BACKEND_NOTEBOOK_HOST_SEND_CHANNELS } from '../../../shared/backend/backend-notebook-ipc-channels'
import { BACKEND_SKILLS_HOST_SEND_CHANNELS } from '#shared/backend/backend-skills-ipc-channels'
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
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { applySavedProxySettings } from '../../host/desktop-http-relay'
import { electronPRRefreshRenderer } from '../../host/electron-pr-refresh-renderer'
import { hasShownVisibleWindow } from '../../host/full-window-broadcast-port'
import { isProxySessionPinnedOverride } from '../../network/proxy-settings'
import { applyBackendTeamRules } from '../../startup/backend-team-capabilities'
import { relaunchApp } from '../../startup/quit/app-relaunch'
import { mainProcessState as state } from '../../startup/main-process-state'
import { fenceMainProcessCloudOnQuit } from '../../startup/cloud-startup/cloud-lifecycle'
import {
  scheduleProfileRelaunch,
  type ProfileRelaunchReason,
  type ProfileReopenNotice
} from '../profiles/orca-profile-relaunch'
import { reportProfileStateSaveDelay } from '../../startup/profile-startup/profile-state-save-delay'
import { focusExistingMainWindow } from '../../window/activation/focus-existing-window'
import { appWindowByKey, windowOfSender } from '../../window/app-window-registry'
import {
  sendToAllFullWindows,
  sendToMainWindow,
  sendToSenderWindow
} from '../../window/app-window-routing'
import { noteWslDistroMayHaveStopped } from '../../wsl/discovery/wsl-background-distro-gate'
import { openAccountSignInLink } from '../accounts/account-sign-in-link-opener'
import {
  broadcastGitHubWorkItemMutation,
  parseGitHubWorkItemMutation
} from '../source-control/github-work-item-mutation-events'
import { routeAgentStatusHostSend } from './backend-agent-status-routing'
import { backgroundRunAwake } from './backend-power'

export type DesktopWindowHostActionHandler = (
  action: BackendWindowHostAction,
  signal?: AbortSignal
) => Promise<unknown>
export type DesktopSettingsSnapshotHandler = (
  settings: Readonly<GlobalSettings>,
  updateUi: Extract<BackendRuntimeCoreIpcHostParams, { op: 'settingsSnapshot' }>['updateUi']
) => void
export type DesktopUiStateChangedHandler = (ui: unknown) => void

let windowHostActionHandler: DesktopWindowHostActionHandler | null = null
let settingsSnapshotHandler: DesktopSettingsSnapshotHandler | null = null
let uiStateChangedHandler: DesktopUiStateChangedHandler | null = null

const SENDER_ONLY_HOST_SEND_CHANNELS = new Set<string>([
  'orcaUninstall:progress',
  'ownership:createdElsewhere',
  'repos:clone-progress',
  'projectGroups:scanNestedProgress',
  'workspaceCleanup:scanProgress',
  'workspaceSpace:progress',
  ...BACKEND_EMULATOR_PUSHES,
  ...BACKEND_FILESYSTEM_HOST_SEND_CHANNELS,
  ...BACKEND_NOTEBOOK_HOST_SEND_CHANNELS,
  ...BACKEND_SKILLS_HOST_SEND_CHANNELS,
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
  if (!target) {
    return 'missing-webcontents'
  }
  if (target.isDestroyed()) {
    return 'destroyed-webcontents'
  }
  if (windowOfSender(target)?.trust !== 'full') {
    return 'non-full-window'
  }
  if (!sendToSenderWindow(target, parsed.channel, ...parsed.args)) {
    return 'send-failed'
  }
  noteMoveMessage(target, parsed.channel, parsed.args[0])
  return null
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

// Electron keeps a successful registration across vetoes. Only registration is one-shot.
let registerProfileRelaunch = (reason: ProfileRelaunchReason): void => {
  relaunchApp(reason)
  registerProfileRelaunch = () => {}
}

export function relaunchBackendProfile(
  reason: ProfileRelaunchReason,
  senderId?: number,
  notice?: ProfileReopenNotice
) {
  state.isQuitting = true
  fenceMainProcessCloudOnQuit()
  return scheduleProfileRelaunch(
    reason,
    senderId === undefined ? null : (webContents.fromId(senderId) ?? null),
    notice,
    registerProfileRelaunch
  )
}

function handleMobileHostAction(
  parsed: Extract<BackendRuntimeCoreIpcHostParams, { op: 'mobile' | 'desktopAway' }>
) {
  if (parsed.op === 'desktopAway') {
    return getRuntimeDesktopSurface().isAwayForMobileNotifications?.() ?? null
  }
  const { action } = parsed
  switch (action.kind) {
    case 'status':
      return publishDesktopRelayStatus(action.status, action.cellUrl, action.clockOffsetMs)
    case 'pairing':
      return publishPairingNotification(action.notification)
    case 'refused':
      return publishUnpairedDeviceAuthFailure()
    case 'open':
      return action.target === 'background'
        ? requestBackgroundWindowOpen()
        : requestMobilePairingUiOpen(action.environmentId)
  }
}

export async function handleDesktopHostAction(
  parsed: Exclude<BackendRuntimeCoreIpcHostParams, { op: 'send' | 'plugin' }>,
  onJiraGrants?: (grants: JiraImageGrantSnapshot[]) => void,
  signal?: AbortSignal
): Promise<unknown> {
  if (signal?.aborted) {
    return null
  }
  if (parsed.op === 'runtimeRpcStartFailure') {
    const { reportBackendRuntimeRpcStartFailure } =
      await import('../../host/backend-runtime-rpc-startup-failure')
    signal?.throwIfAborted()
    reportBackendRuntimeRpcStartFailure(parsed)
    return null
  }
  if (parsed.op === 'uninstall') {
    const { uninstallDesktop } = await import('../orca-uninstall-desktop')
    signal?.throwIfAborted()
    const { action } = parsed
    if (action.kind === 'reveal') {
      return uninstallDesktop.reveal(action.path)
    }
    if (action.kind === 'openWindowsUninstaller') {
      return uninstallDesktop.openWindowsUninstaller(action.path)
    }
    return uninstallDesktop[action.kind]()
  }
  if (parsed.op === 'mobile' || parsed.op === 'desktopAway') {
    return handleMobileHostAction(parsed)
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
  if (
    parsed.op === 'markMovePagesOutdated' ||
    parsed.op === 'wslMovePresence' ||
    parsed.op === 'reloadForMove'
  ) {
    return handleMoveWindowAction(parsed)
  }
  if (parsed.op === 'wslMoveBrowser') {
    const { handleBackendWslMoveBrowser } = await import('./backend-wsl-move-browser')
    signal?.throwIfAborted()
    return handleBackendWslMoveBrowser(parsed.action)
  }
  if (parsed.op === 'shownVisibleWindow') {
    return Boolean(await hasShownVisibleWindow())
  }
  if (parsed.op === 'confirmElevatedRestart') {
    const { confirmElevatedRestart } =
      await import('../../startup/quit/windows-administrator-restart')
    return confirmElevatedRestart(signal)
  }
  if (parsed.op === 'profileRelaunch') {
    return relaunchBackendProfile(parsed.reason, parsed.senderId, parsed.notice)
  }
  if (parsed.op === 'openExternal') {
    try {
      const { allowedAccountUrl } = await import('./backend-account-url')
      const url = allowedAccountUrl(parsed.url, parsed.consoleOrigin)
      if (url && !signal?.aborted) {
        await shell.openExternal(url)
        return null
      }
    } catch {
      // Shell failures can include the entire sign-in or console link.
    }
    throw new Error('orca_cloud_auth_browser_open_failed')
  }
  if (parsed.op === 'sshHolds') {
    retainBackendSshHolds(parsed.value)
    return null
  }
  if (parsed.op === 'dashboardPreview') {
    const { hasDashboardPreview } = await import('../dashboard/dashboard-popout')
    return hasDashboardPreview(parsed.ptyId)
  }
  if (parsed.op === 'isOwnAppProcess') {
    const { isOwnAppProcess } =
      await import('../../browser/network/tunnels/remote-browser-socks-client-owner')
    return isOwnAppProcess(parsed.pid)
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
  if (parsed.op === 'wslDistroMayHaveStopped') {
    let observedAt: number | undefined
    if (parsed.observedMonotonicMs !== undefined) {
      const monotonicNowMs = Number(process.hrtime.bigint()) / 1_000_000
      observedAt = performance.now() - Math.max(0, monotonicNowMs - parsed.observedMonotonicMs)
    }
    noteWslDistroMayHaveStopped(parsed.distro, {
      ...(parsed.shellExit ? { shellExit: true } : {}),
      ...(parsed.seen ? { seen: true } : {}),
      ...(parsed.disappeared ? { disappeared: true } : {}),
      ...(observedAt !== undefined ? { observedAt } : {})
    })
    return null
  }
  if (parsed.op === 'resetMacFolderAccess') {
    const { resetAndPromptMacFolderAccess } =
      await import('../../daemon/permissions/daemon-folder-access-reset')
    return resetAndPromptMacFolderAccess(parsed.cwdClass, parsed.canonicalPath, signal)
  }
  if (parsed.op === 'deviceClipboard') {
    try {
      const { publishClipboardText } =
        await import('../../window/clipboard/clipboard-text-publisher')
      const expected = parsed.expectedChangeCount
      if (expected !== undefined) {
        const { readHostChangeCount } = await import('../../emulator/simulator-host-clipboard')
        let result: number | null | false = false
        await publishClipboardText(
          parsed.text,
          'ordinary',
          async () =>
            !signal?.aborted && (await readHostChangeCount()) === expected && !signal?.aborted,
          async () => {
            result = await readHostChangeCount()
          }
        )
        return result
      }
      await publishClipboardText(parsed.text, 'ordinary', () => !signal?.aborted)
      return !signal?.aborted
    } catch {
      return false
    }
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
  if (parsed.op === 'appMetrics') {
    return readDesktopMetrics()
  }
  if (parsed.op === 'restartToFinishMove') {
    const { restartToFinishMove } = await import('../wsl/restart-to-finish-move')
    if (!signal?.aborted) {
      restartToFinishMove(undefined, parsed.reason)
    }
    return null
  }
  if (parsed.op === 'desktopNotice') {
    return getRuntimeDesktopSurface().showNotification(parsed.notice)
  }
  if (parsed.op === 'removeNotices') {
    getRuntimeDesktopSurface().removeNotifications?.(parsed.paneKey, parsed.ids)
    return null
  }
  if (parsed.op === 'notificationEvent') {
    const { receiveNotificationEvent } =
      await import('../notifications/backend-notification-bridge')
    receiveNotificationEvent(parsed.event)
    return null
  }
  if (parsed.op === 'backgroundRunAwake') {
    backgroundRunAwake.update(parsed.sequence, parsed.held)
    return null
  }
  if (parsed.op === 'teamRules') {
    applyBackendTeamRules(parsed)
    return null
  }
  if (parsed.op === 'savedBrowserTabs') {
    acceptSavedBrowserTabs(parsed)
    return null
  }
  if (parsed.op === 'settingsSnapshot') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Backend pushes its GlobalSettings snapshot over the private control channel.
    const settings = parsed.settings as unknown as Readonly<GlobalSettings>
    settingsSnapshotHandler?.(settings, parsed.updateUi)
    return null
  }
  if (parsed.op === 'bunAotRuntime') {
    setBunAotHelpersHeld(parsed.held)
    setInstalledBunAotRuntimePath(parsed.path)
    return null
  }
  if (parsed.op === 'profileSaveDelay') {
    reportProfileStateSaveDelay(parsed.delayed)
    return null
  }
  if (parsed.op === 'speechMicrophone') {
    await (await import('../lazy-speech-handlers')).requestSpeechMicrophone()
    return null
  }
  if (parsed.op === 'speechLocale') {
    return (await import('../../i18n/main-i18n')).getMainSystemLocale()
  }
  if (parsed.op === 'resolveProxy') {
    // A fixed rule omits credentials. Let the core use its original proxy URL.
    const proxySession = session.defaultSession
    return isProxySessionPinnedOverride(proxySession)
      ? 'DIRECT'
      : proxySession.resolveProxy(parsed.url)
  }
  if (parsed.op === 'openAccountSignInLink') {
    openAccountSignInLink(parsed.provider, parsed.signInLink)
    return null
  }
  return applySavedProxySettings(parsed)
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
  if (
    parsed.channel === 'settings:file-status-changed' ||
    parsed.channel === 'agentHooks:changed'
  ) {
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
  if (
    (parsed.channel === 'speech:downloadProgress' && parsed.senderId === null) ||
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
  if (routeWslHostSend(parsed)) {
    return
  }
  if (
    WSL_HOST_PUSH_CHANNELS.some((channel) => channel === parsed.channel) ||
    parsed.channel === 'bun-aot-runtime:progress' ||
    parsed.channel === 'app:structuredAgentSessionsHeldChanged' ||
    parsed.channel === 'app:agentSessionUploadRemoved' ||
    isCatalogBroadcast(parsed.channel) ||
    BACKEND_SSH_HOST_SEND_CHANNELS.some((channel) => channel === parsed.channel)
  ) {
    sendToAllFullWindows(parsed.channel, ...parsed.args)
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
