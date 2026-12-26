import { ORCA_BROWSER_CLI_COMMAND_KEYS } from '../../shared/browser/automation/orca-browser-cli-commands'
import type { HandlerGroup } from '../dispatch/handler-group-manifest'

// `open-url` opens on the paired client, not in a tab, so it stays a root command.
function browserCommandKey(key: string): string {
  return key === 'open-url' || key.startsWith('browser ') ? key : `browser ${key}`
}

function underBrowserCommand(group: HandlerGroup): HandlerGroup {
  return {
    name: group.name,
    keys: group.keys.map(browserCommandKey),
    load: async () =>
      Object.fromEntries(
        Object.entries(await group.load()).map(([key, handler]) => [
          browserCommandKey(key),
          handler
        ])
      )
  }
}

const GROUPS: readonly HandlerGroup[] = [
  {
    name: 'browser-extension',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-extension'],
    load: async () => (await import('./browser-extension.js')).BROWSER_EXTENSION_HANDLERS
  },
  {
    name: 'browser-identity',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-identity'],
    load: async () => (await import('./browser-identity.js')).BROWSER_IDENTITY_HANDLERS
  },
  {
    name: 'browser-password',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-password'],
    load: async () => (await import('./browser-password-login.js')).BROWSER_PASSWORD_LOGIN_HANDLERS
  },
  {
    name: 'browser-nav',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-nav'],
    load: async () => (await import('./browser-nav.js')).BROWSER_NAV_HANDLERS
  },
  {
    name: 'browser-interact',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-interact'],
    load: async () => (await import('./browser-interact.js')).BROWSER_INTERACT_HANDLERS
  },
  {
    name: 'browser-tab',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-tab'],
    load: async () => (await import('./browser-tab.js')).BROWSER_TAB_HANDLERS
  },
  {
    name: 'browser-profile',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-profile'],
    load: async () => (await import('./browser-profile.js')).BROWSER_PROFILE_HANDLERS
  },
  {
    name: 'browser-cookie',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-cookie'],
    load: async () => (await import('./browser-cookie.js')).BROWSER_COOKIE_HANDLERS
  },
  {
    name: 'browser-capture',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-capture'],
    load: async () => (await import('./browser-capture.js')).BROWSER_CAPTURE_HANDLERS
  },
  {
    name: 'browser-env',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-env'],
    load: async () => (await import('./browser-env.js')).BROWSER_ENV_HANDLERS
  },
  {
    name: 'browser-storage',
    keys: ORCA_BROWSER_CLI_COMMAND_KEYS['browser-storage'],
    load: async () => (await import('./browser-storage.js')).BROWSER_STORAGE_HANDLERS
  }
]

export const BROWSER_HANDLER_GROUPS = GROUPS.map(underBrowserCommand)
