import type { GoogleCookieClearLocalTarget } from '#shared/browser/cookies/browser-google-cookie-clear'
import type {
  BrowserCaptureCleanPageArgs,
  BrowserCleanPageCapture
} from '#shared/browser/element-grab/browser-grab-clean-capture'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type {
  BrowserServerDownloadCopyArgs,
  BrowserServerDownloadCopyResult
} from '#shared/browser/downloads/browser-server-download-copy'
import {
  BROWSER_AGENT_ACTIVITY_CHANNEL,
  BROWSER_AGENT_CURSOR_ARRIVED_CHANNEL,
  BROWSER_AGENT_CURSOR_CHANNEL,
  BROWSER_AGENT_VIEWPORT_CHANNEL,
  type BrowserAgentActivityEvent,
  type BrowserAgentCursorEvent,
  type BrowserAgentViewportEvent
} from '#shared/browser/automation/browser-agent-activity-contract'
import {
  BROWSER_HOST_PIXEL_RATIO_CHANNEL,
  BROWSER_SCREENCAST_FIT_SCALE_CHANNEL,
  BROWSER_SCREENCAST_VIEWPORT_CHANNEL,
  BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL,
  type BrowserScreencastHostViewportEvent
} from '#shared/browser/runtime/runtime-browser-screencast-contracts'
import type { PreloadApi } from '../../api-types'
import type { BrowserUserAgentMode } from '#shared/browser/identity/browser-user-agent-mode'
import type { ManagedBrowserProfileOwner } from '#shared/browser/profiles/browser-profile-scope'
import type {
  BrowserGrabActionShortcutArgs,
  BrowserSetGrabModeArgs,
  BrowserAwaitGrabSelectionArgs,
  BrowserCancelGrabArgs,
  BrowserCaptureSelectionScreenshotArgs,
  GrabIntent
} from '#shared/browser/element-grab/browser-grab-types'
import type {
  BrowserDataImportRequest,
  BrowserImportFileKind
} from '#shared/browser/import/browser-data-import-types'
import type {
  BrowserClientHostCookieImportArgs,
  BrowserProfileCookieImportArgs
} from '#shared/browser/workspaces/browser-workspace-types'
import type {
  BrowserSitePermissionKey,
  BrowserSitePermissionDecision
} from '#shared/browser/site-settings/browser-site-permission'
import type {
  BrowserContextMenuRequestedEvent,
  BrowserOpenLinkInOrcaTabEvent,
  BrowserTargetUrlChangedEvent
} from '#shared/browser/guest-lifecycle/browser-guest-events'

export const browserPageInteractionAndSessionsApi = {
  onContextMenuRequested: (
    callback: (event: BrowserContextMenuRequestedEvent) => void
  ): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserContextMenuRequestedEvent) =>
      callback(data)
    return subscribeToIpc('browser:context-menu-requested', listener)
  },
  onContextMenuDismissed: (callback: (event: { browserPageId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { browserPageId: string }) =>
      callback(data)
    return subscribeToIpc('browser:context-menu-dismissed', listener)
  },
  onTargetUrlChanged: (callback: (event: BrowserTargetUrlChangedEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserTargetUrlChangedEvent) =>
      callback(data)
    return subscribeToIpc('browser:target-url-changed', listener)
  },
  onNavigationUpdate: (
    callback: (event: { browserPageId: string; url: string; title: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; url: string; title: string }
    ) => callback(data)
    return subscribeToIpc('browser:navigation-update', listener)
  },
  onActivateView: (
    callback: (data: { worktreeId?: string; browserPageId?: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { worktreeId?: string; browserPageId?: string }
    ) => callback(data)
    return subscribeToIpc('browser:activateView', listener)
  },
  onCapturePaintHold: (
    callback: (data: { browserPageId: string; held: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; held: boolean }
    ) => callback(data)
    return subscribeToIpc('browser:capturePaintHold', listener)
  },
  onAgentViewportApplied: (callback: (data: BrowserAgentViewportEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserAgentViewportEvent) =>
      callback(data)
    return subscribeToIpc(BROWSER_AGENT_VIEWPORT_CHANNEL, listener)
  },
  onScreencastViewportApplied: (
    callback: (data: BrowserScreencastHostViewportEvent) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: BrowserScreencastHostViewportEvent
    ) => callback(data)
    return subscribeToIpc(BROWSER_SCREENCAST_VIEWPORT_CHANNEL, listener)
  },
  reportHostDevicePixelRatio: (ratio: number): void => {
    ipcRenderer.send(BROWSER_HOST_PIXEL_RATIO_CHANNEL, ratio)
  },
  reportScreencastFitScale: (guestId: number, scale: number): void => {
    ipcRenderer.send(BROWSER_SCREENCAST_FIT_SCALE_CHANNEL, { guestId, scale })
  },
  screencastViewportReady: (token: string): void => {
    ipcRenderer.send(BROWSER_SCREENCAST_VIEWPORT_READY_CHANNEL, { token })
  },
  onAgentInputFocusGuard: (
    callback: (data: { browserPageId: string; token: string; active: boolean }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { browserPageId: string; token: string; active: boolean }
    ) => callback(data)
    return subscribeToIpc('browser:agentInputFocusGuard', listener)
  },
  agentInputFocusGuardReady: (token: string, composing: boolean): void => {
    ipcRenderer.send('browser:agentInputFocusGuardReady', { token, composing })
  },
  onAgentActivity: (callback: (data: BrowserAgentActivityEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserAgentActivityEvent) =>
      callback(data)
    return subscribeToIpc(BROWSER_AGENT_ACTIVITY_CHANNEL, listener)
  },
  onAgentCursor: (callback: (data: BrowserAgentCursorEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserAgentCursorEvent) =>
      callback(data)
    return subscribeToIpc(BROWSER_AGENT_CURSOR_CHANNEL, listener)
  },
  agentCursorArrived: (sequence: number): void => {
    ipcRenderer.send(BROWSER_AGENT_CURSOR_ARRIVED_CHANNEL, { sequence })
  },
  onPaneFocus: (
    callback: (data: { worktreeId: string | null; browserPageId: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: { worktreeId: string | null; browserPageId: string }
    ) => callback(data)
    return subscribeToIpc('browser:pane-focus', listener)
  },
  onOpenLinkInOrcaTab: (callback: (event: BrowserOpenLinkInOrcaTabEvent) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserOpenLinkInOrcaTabEvent) =>
      callback(data)
    return subscribeToIpc('browser:open-link-in-orca-tab', listener)
  },
  cancelDownload: (args: { downloadId: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:cancelDownload', args),
  copyServerDownload: (
    args: BrowserServerDownloadCopyArgs
  ): Promise<BrowserServerDownloadCopyResult> =>
    ipcRenderer.invoke('browser:copyServerDownload', args),
  cancelServerDownloadCopy: (args: { copyId: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:cancelServerDownloadCopy', args),
  setGrabMode: (args: BrowserSetGrabModeArgs) => ipcRenderer.invoke('browser:setGrabMode', args),
  awaitGrabSelection: (args: BrowserAwaitGrabSelectionArgs) =>
    ipcRenderer.invoke('browser:awaitGrabSelection', args),
  cancelGrab: (args: BrowserCancelGrabArgs): Promise<boolean> =>
    ipcRenderer.invoke('browser:cancelGrab', args),
  setGrabLabelAvoidArea: (args: {
    browserPageId: string
    area: {
      x: number
      y: number
      width: number
      height: number
      frameWidth: number
      frameHeight: number
    } | null
  }): Promise<boolean> => ipcRenderer.invoke('browser:setGrabLabelAvoidArea', args),
  grabPickedElementPresent: (args: {
    browserPageId: string
    selectionId: string
    interactive?: boolean
  }): Promise<boolean | null> => ipcRenderer.invoke('browser:grabPickedElementPresent', args),
  captureSelectionScreenshot: (args: BrowserCaptureSelectionScreenshotArgs) =>
    ipcRenderer.invoke('browser:captureSelectionScreenshot', args),
  extractHoverPayload: (args: { browserPageId: string }) =>
    ipcRenderer.invoke('browser:extractHoverPayload', args),
  navigateGrabSelection: (args: { browserPageId: string; direction: string }) =>
    ipcRenderer.invoke('browser:navigateGrabSelection', args),
  captureCleanPage: (args: BrowserCaptureCleanPageArgs): Promise<BrowserCleanPageCapture | null> =>
    ipcRenderer.invoke('browser:captureCleanPage', args),
  onGrabModeToggle: (
    callback: (browserPageId: string, intent: GrabIntent) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      browserPageId: string,
      intent: GrabIntent
    ) => callback(browserPageId, intent)
    return subscribeToIpc('browser:grabModeToggle', listener)
  },
  onGrabPolicyRetired: (
    callback: (args: { browserPageId: string; requestId?: string }) => void
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      args: { browserPageId: string; requestId?: string }
    ): void => callback(args)
    return subscribeToIpc('browser:grabPolicyRetired', listener)
  },
  onGrabActionShortcut: (callback: (args: BrowserGrabActionShortcutArgs) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: BrowserGrabActionShortcutArgs) =>
      callback(data)
    return subscribeToIpc('browser:grabActionShortcut', listener)
  },
  onGuestEscape: (callback: (args: { browserPageId: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { browserPageId: string }) =>
      callback(data)
    return subscribeToIpc('browser:guestEscape', listener)
  },
  sessionListProfiles: () => ipcRenderer.invoke('browser:session:listProfiles'),
  sessionGetDefaultProfile: (): Promise<string | null> =>
    ipcRenderer.invoke('browser:session:getDefaultProfile'),
  onSessionProfilesChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc('browser:session:profilesChanged', listener)
  },
  prepareSshWorkspacePartition: (args: {
    targetId: string
    expectedSshTargetGeneration?: number
    browserProfileId?: string
    skipProbe?: boolean
  }): Promise<{ partition: string }> =>
    ipcRenderer.invoke('browser:prepareSshWorkspacePartition', args),
  sessionCreateProfile: (args: { scope: 'default' | 'isolated' | 'imported'; label: string }) =>
    ipcRenderer.invoke('browser:session:createProfile', args),
  sessionEnsureManagedProfile: (args: { owner: ManagedBrowserProfileOwner; label: string }) =>
    ipcRenderer.invoke('browser:session:ensureManagedProfile', args),
  identityGet: () => ipcRenderer.invoke('browser:identity:get'),
  identitySet: (mode: BrowserUserAgentMode) => ipcRenderer.invoke('browser:identity:set', mode),
  sessionDeleteProfile: (args: { profileId: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:session:deleteProfile', args),
  sessionRenameProfile: (args: { profileId: string; label: string }) =>
    ipcRenderer.invoke('browser:session:renameProfile', args),
  sessionSetDefaultProfile: (args: {
    profileId: string | null
  }): Promise<{ defaultProfileId: string | null } | null> =>
    ipcRenderer.invoke('browser:session:setDefaultProfile', args),
  sessionImportCookies: (args: BrowserProfileCookieImportArgs) =>
    ipcRenderer.invoke('browser:session:importCookies', args),
  sessionImportCookiesForClientHost: (args: BrowserClientHostCookieImportArgs) =>
    ipcRenderer.invoke('browser:session:importCookiesForClientHost', args),
  sessionResolvePartition: (args: { profileId: string | null }): Promise<string | null> =>
    ipcRenderer.invoke('browser:session:resolvePartition', args),
  sessionDetectBrowsers: (family?: 'firefox', cookiesOnly?: boolean) =>
    ipcRenderer.invoke('browser:session:detectBrowsers', family, cookiesOnly),
  sessionDetectBrowsersForClientHost: (args: { environmentId: string }) =>
    ipcRenderer.invoke('browser:session:detectBrowsersForClientHost', args),
  sessionImportDataFromBrowser: (args: BrowserDataImportRequest) =>
    ipcRenderer.invoke('browser:session:importDataFromBrowser', args),
  sessionImportSources: {
    canOfferPasswordFile: (profileId: string) =>
      ipcRenderer.invoke('browser:session:canOfferPasswordFile', profileId),
    chooseFolder: (profileId: string, path?: string, requestId?: string) =>
      ipcRenderer.invoke('browser:session:chooseImportFolder', profileId, path, requestId),
    previewFolderCounts: (id: string) =>
      ipcRenderer.invoke('browser:session:previewImportFolder', id, 'counts'),
    previewFolder: (id: string, mode?: 'allow-pending') =>
      ipcRenderer.invoke('browser:session:previewImportFolder', id, mode),
    previewBrowser: (
      family: string,
      directory: string,
      mode?: 'extensionNames',
      requestId?: string
    ) =>
      ipcRenderer.invoke(
        'browser:session:previewImportBrowser',
        family,
        directory,
        mode,
        requestId
      ),
    chooseFile: (profileId: string, kinds: BrowserImportFileKind[]) =>
      ipcRenderer.invoke('browser:session:chooseImportFile', profileId, kinds),
    release: (id: string) => ipcRenderer.invoke('browser:session:releaseImportSource', id),
    stop: (runId: string) => ipcRenderer.invoke('browser:session:stopImport', runId)
  },
  sessionClientRouteImportSources: (args: { environmentId: string } | { sshTargetId: string }) =>
    ipcRenderer.invoke('browser:session:clientRouteImportSources', args),
  sessionGoogleCookieClearTarget: (args: { profileId: string; environmentId: string | null }) =>
    ipcRenderer.invoke('browser:session:googleCookieClearTarget', args),
  sessionClearGoogleCookies: (target: GoogleCookieClearLocalTarget) =>
    ipcRenderer.invoke('browser:session:clearGoogleCookies', target),
  sessionClearCookies: (args: { profileId: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:session:clearCookies', args),
  sessionClearCookiesForClientHost: (args: { environmentId: string; profileId: string }) =>
    ipcRenderer.invoke('browser:session:clearCookiesForClientHost', args),
  sessionClearCookiesForSshHost: (args: { sshTargetId: string; profileId: string }) =>
    ipcRenderer.invoke('browser:session:clearCookiesForSshHost', args),
  sitePermissionsList: (args: { profileId: string }) =>
    ipcRenderer.invoke('browser:sitePermissions:list', args),
  sitePermissionsSet: (args: {
    profileId: string
    origin: string
    permission: BrowserSitePermissionKey
    decision: BrowserSitePermissionDecision | null
  }) => ipcRenderer.invoke('browser:sitePermissions:set', args),
  notifyActiveTabChanged: (args: { browserPageId: string }): Promise<boolean> =>
    ipcRenderer.invoke('browser:activeTabChanged', args)
} satisfies Partial<PreloadApi['browser']>
