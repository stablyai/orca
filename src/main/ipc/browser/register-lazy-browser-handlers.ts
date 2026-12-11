import { ipcMain } from 'electron'
import {
  BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL,
  BROWSER_PASSKEY_REQUEST_LIST_CHANNEL
} from '../../../shared/browser/prompts/browser-passkey-request'
import type { BrowserMemorySaverSettingsSource } from '../../browser/guest-lifecycle/browser-memory-saver-settings-sync'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import {
  registerBrowserPasswordsHandlers,
  type BrowserPasswordsSettingsSource
} from './browser-passwords-ipc'
import { registerLazyBrowserExtensionIpcHandlers } from './lazy-browser-extension-ipc'
import {
  registerLazyBrowserDictationHandlers,
  registerLazyBrowserGrabHandlers,
  resetLazyGrabModeState
} from './lazy-browser-grab-and-dictation-ipc'
import { registerLazyBrowserSessionProfileHandlers } from './lazy-browser-session-profile-ipc'

const BROWSER_CORE_IPC_CHANNELS = [
  'browser:registerGuest',
  'browser:isGuestRegistered',
  'browser:getGuestMetadata',
  'browser:repairGuestRegistration',
  'browser:unregisterGuest',
  'browser:activeTabChanged',
  'browser:proceedCertificate',
  'browser:openDevTools',
  'browser:closeDevTools',
  'browser:setDevToolsDockBounds',
  'browser:addWordToDictionary',
  'browser:copyImageAt',
  'browser:setViewportOverride',
  'browser:setAnnotationViewportBridge',
  'browser:acceptDownload',
  'browser:cancelDownload',
  'browser:publishClientPageMetadata',
  'browser:setPageAudioMuted',
  'browser:getPageSiteDisplay',
  'browser:zoomPage',
  'browser:setPageSiteColorScheme',
  'browser:setPageSiteFitWidth',
  'browser:preparePageAttach',
  'browser:reserveGuestDiscard',
  'browser:acknowledgeGuestRemoval',
  'browser:wakeClientPage',
  'browser:getGuestDiscardProtection',
  'browser:respondWebAuthnAccount',
  BROWSER_PASSKEY_REQUEST_CANCEL_PAGE_CHANNEL,
  BROWSER_PASSKEY_REQUEST_LIST_CHANNEL,
  'browser:respondPagePrompt',
  'browser:openStreamedExternalAppLink'
] as const

export function registerLazyBrowserHandlers(
  store: BrowserPasswordsSettingsSource & BrowserMemorySaverSettingsSource
): void {
  resetLazyGrabModeState()
  for (const channel of BROWSER_CORE_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(BROWSER_CORE_IPC_CHANNELS, async (ipc) => {
    const { registerBrowserCoreHandlers } = await import('./browser')
    registerBrowserCoreHandlers(store, ipc)
  })
  registerLazyBrowserDictationHandlers()
  registerLazyBrowserGrabHandlers()
  registerLazyBrowserSessionProfileHandlers()
  registerLazyBrowserExtensionIpcHandlers()
  registerBrowserPasswordsHandlers(store)
}
