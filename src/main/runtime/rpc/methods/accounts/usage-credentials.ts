import { defineMethod } from '../../core'
import {
  UsageCredentialApiKeyParams,
  UsageCredentialSessionCookieParams,
  ZcodePlanRemoveParams,
  ZcodePlanSaveParams,
  ZcodePlanSelectParams
} from '../../../../../shared/rpc-contract/accounts/usage-credentials-params'
import {
  assertMiniMaxCredentialOpensHere,
  clearMiniMaxApiKeyCredential,
  clearMiniMaxSessionCookieCredential,
  getMiniMaxCredentialsStatus,
  saveMiniMaxApiKeyCredential,
  saveMiniMaxSessionCookieCredential
} from '../../../../minimax/minimax-credential-commands'
import {
  getZcodePlanCredentialsStatus,
  removeZcodePlanCredential,
  saveZcodePlanCredential,
  selectZcodePlanCredential
} from '../../../../zcode/zcode-plan-credential-commands'
import {
  assertDeepSeekApiKeyOpensHere,
  clearDeepSeekApiKeyCredential,
  getDeepSeekCredentialsStatus,
  saveDeepSeekApiKeyCredential
} from '../../../../deepseek/deepseek-credential-commands'

// Host pollers own these keys; replies expose presence/protection only. Hosts without pollers refuse calls (including WSL).
// Never overwrite keys sealed by another Orca app; forgetting them is allowed.
export const USAGE_CREDENTIAL_METHODS = [
  defineMethod({
    name: 'accounts.minimaxCredentialsStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      runtime.requireUsageRateLimits()
      return getMiniMaxCredentialsStatus()
    }
  }),
  defineMethod({
    name: 'accounts.minimaxSaveApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: UsageCredentialApiKeyParams,
    handler: async ({ apiKey }, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      await assertMiniMaxCredentialOpensHere('apiKey')
      return saveMiniMaxApiKeyCredential(rateLimits, apiKey)
    }
  }),
  defineMethod({
    name: 'accounts.minimaxClearApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return clearMiniMaxApiKeyCredential(rateLimits)
    }
  }),
  defineMethod({
    name: 'accounts.minimaxSaveSessionCookie',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: UsageCredentialSessionCookieParams,
    handler: async ({ cookie }, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      await assertMiniMaxCredentialOpensHere('cookie')
      return saveMiniMaxSessionCookieCredential(rateLimits, cookie)
    }
  }),
  defineMethod({
    name: 'accounts.minimaxClearSessionCookie',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return clearMiniMaxSessionCookieCredential(rateLimits)
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanCredentialsStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      runtime.requireUsageRateLimits()
      return getZcodePlanCredentialsStatus()
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanSaveApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: UsageCredentialApiKeyParams,
    handler: async ({ apiKey }, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return saveZcodePlanCredential(rateLimits, { apiKey }, 'primary', { requireOpenSeal: true })
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanClearApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return removeZcodePlanCredential(rateLimits, undefined, 'primary')
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanSave',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ZcodePlanSaveParams,
    handler: async (plan, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return saveZcodePlanCredential(rateLimits, plan, 'plan', { requireOpenSeal: true })
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanRemove',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ZcodePlanRemoveParams,
    handler: async ({ id }, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return removeZcodePlanCredential(rateLimits, id)
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanSelect',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: ZcodePlanSelectParams,
    handler: async ({ id }, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return selectZcodePlanCredential(rateLimits, id)
    }
  }),
  defineMethod({
    name: 'accounts.deepseekCredentialsStatus',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      runtime.requireUsageRateLimits()
      return getDeepSeekCredentialsStatus()
    }
  }),
  defineMethod({
    name: 'accounts.deepseekSaveApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: UsageCredentialApiKeyParams,
    handler: async ({ apiKey }, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      await assertDeepSeekApiKeyOpensHere()
      return saveDeepSeekApiKeyCredential(rateLimits, apiKey)
    }
  }),
  defineMethod({
    name: 'accounts.deepseekClearApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    params: null,
    handler: async (_, { runtime }) => {
      const rateLimits = runtime.requireUsageRateLimits()
      return clearDeepSeekApiKeyCredential(rateLimits)
    }
  })
] as const
