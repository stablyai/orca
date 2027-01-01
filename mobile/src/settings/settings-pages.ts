export const SETTINGS_PATH = '/settings'

/** The settings pages a page draws; pairing, sign-in and troubleshooting stay the app's own. */
const SETTINGS_PAGES = new Set([
  '/appearance-settings',
  '/browser-settings',
  '/native-chat-settings',
  '/terminal-settings',
  '/host-settings',
  '/terminal-font-settings',
  '/terminal-keys',
  '/notifications',
  '/voice-settings',
  '/about'
])

export const isSettingsPage = (href: string): boolean =>
  SETTINGS_PAGES.has(href.split(/[?#]/)[0] ?? '')
