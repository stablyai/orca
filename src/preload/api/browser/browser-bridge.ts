import { browserGuestRegistrationAndDownloadsApi } from './browser-bridge-guest-registration-and-downloads'
import { browserSiteDisplayApi } from './browser-bridge-site-display'
import { browserPageInteractionAndSessionsApi } from './browser-bridge-page-interaction-and-sessions'
import { browserExtensionsApi } from './browser-bridge-extensions'
import { browserExtensionToolbarApi } from './browser-bridge-extension-toolbar'
import { browserExtensionSidePanelApi } from './browser-bridge-extension-side-panels'
import { browserExtensionWebStoreApi } from './browser-bridge-extension-webstore'
import { browserExtensionContextMenuApi } from './browser-bridge-extension-context-menu'
import { browserPasskeyRequestsApi } from './browser-bridge-passkey-requests'
import { browserRemoteHostControlApi } from './browser-bridge-remote-host-control'
import { browserRemoteDesktopApi } from './browser-bridge-remote-desktop'
import type { PreloadApi } from '../../api-types'

export const browserApi = {
  ...browserGuestRegistrationAndDownloadsApi,
  ...browserSiteDisplayApi,
  ...browserPageInteractionAndSessionsApi,
  ...browserExtensionsApi,
  ...browserExtensionToolbarApi,
  ...browserExtensionSidePanelApi,
  ...browserExtensionWebStoreApi,
  ...browserExtensionContextMenuApi,
  ...browserPasskeyRequestsApi,
  ...browserRemoteHostControlApi,
  ...browserRemoteDesktopApi
} satisfies PreloadApi['browser']
