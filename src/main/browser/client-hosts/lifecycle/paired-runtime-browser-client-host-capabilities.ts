import { BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-profile-switch-protocol'
import {
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY
} from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-file-channel-protocol'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY
} from '../../../../shared/browser/client-hosting/browser-client-host-protocol'

export const pairedBrowserClientHostCapabilities = [
  'webview',
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PAGE_LAZY_INITIALIZATION_CAPABILITY,
  BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY,
  BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
  BROWSER_CLIENT_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_MOUSE_CLICK_EXPECT_URL_HOST_CAPABILITY,
  BROWSER_CLIENT_FILE_CHANNEL_HOST_CAPABILITY
] as const
