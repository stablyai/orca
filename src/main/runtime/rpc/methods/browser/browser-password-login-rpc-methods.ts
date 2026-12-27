import { defineMethod } from '../../core'
import { browserPasswordAgentBotOf } from '../../../../browser-passwords/browser-password-agent-bot'
import {
  BrowserPasswordLogin,
  BrowserPasswordLogins
} from '#shared/rpc-contract/browser/browser-password-login-params'

// Not in the desktop-bridge or client-automation lists: a remote host or server page never gets these.
export const BROWSER_PASSWORD_LOGIN_METHODS = [
  defineMethod({
    name: 'browser.passwordLogins',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BrowserPasswordLogins,
    handler: async (params, { runtime }) => runtime.browserPasswordLogins(params)
  }),
  defineMethod({
    name: 'browser.passwordLogin',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: BrowserPasswordLogin,
    // The token is checked here and goes no further: only the bot it names reaches the login.
    handler: async ({ botToken, ...params }, { runtime, pairedDeviceId }) =>
      runtime.browserPasswordLogin(
        params,
        browserPasswordAgentBotOf(runtime, botToken, pairedDeviceId)
      )
  })
]
