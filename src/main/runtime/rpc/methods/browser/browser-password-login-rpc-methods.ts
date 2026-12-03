import { defineMethod } from '../../core'
import {
  BrowserPasswordLogin,
  BrowserPasswordLogins
} from '../../../../../shared/rpc-contract/browser/browser-password-login-params'

// Not in the desktop-bridge or client-automation lists: a remote host or server page never gets these.
export const BROWSER_PASSWORD_LOGIN_METHODS = [
  defineMethod({
    name: 'browser.passwordLogins',
    permission: 'workspace',
    params: BrowserPasswordLogins,
    handler: async (params, { runtime }) => runtime.browserPasswordLogins(params)
  }),
  defineMethod({
    name: 'browser.passwordLogin',
    permission: 'workspace',
    params: BrowserPasswordLogin,
    handler: async (params, { runtime }) => runtime.browserPasswordLogin(params)
  })
]
