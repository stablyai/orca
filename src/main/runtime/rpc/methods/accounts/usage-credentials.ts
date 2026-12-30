import { defineMethod } from '../../core'
import {
  UsageCredentialApiKeyParams,
  UsageCredentialSessionCookieParams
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
  assertZcodePlanApiKeyOpensHere,
  clearZcodePlanApiKeyCredential,
  getZcodePlanCredentialsStatus,
  saveZcodePlanApiKeyCredential
} from '../../../../zcode/zcode-plan-credential-commands'
import {
  assertDeepSeekApiKeyOpensHere,
  clearDeepSeekApiKeyCredential,
  getDeepSeekCredentialsStatus,
  saveDeepSeekApiKeyCredential
} from '../../../../deepseek/deepseek-credential-commands'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

// Host pollers own these keys; replies expose presence/protection only. Hosts without pollers refuse calls (including WSL).
// Never overwrite keys sealed by another Orca app; forgetting them is allowed.
export const USAGE_CREDENTIAL_METHODS = [
  defineMethod({
    name: 'accounts.minimaxCredentialsStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _,
      { runtime }
    ): Promise<RpcResultByMethod['accounts.minimaxCredentialsStatus']> => {
      runtime.parts.host.accounts.requireUsageRateLimits()
      return getMiniMaxCredentialsStatus()
    }
  }),
  defineMethod({
    name: 'accounts.minimaxSaveApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: UsageCredentialApiKeyParams,
    handler: async (
      { apiKey },
      { runtime }
    ): Promise<RpcResultByMethod['accounts.minimaxSaveApiKey']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      await assertMiniMaxCredentialOpensHere('apiKey')
      return saveMiniMaxApiKeyCredential(rateLimits, apiKey)
    }
  }),
  defineMethod({
    name: 'accounts.minimaxClearApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, { runtime }): Promise<RpcResultByMethod['accounts.minimaxClearApiKey']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      return clearMiniMaxApiKeyCredential(rateLimits)
    }
  }),
  defineMethod({
    name: 'accounts.minimaxSaveSessionCookie',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: UsageCredentialSessionCookieParams,
    handler: async (
      { cookie },
      { runtime }
    ): Promise<RpcResultByMethod['accounts.minimaxSaveSessionCookie']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      await assertMiniMaxCredentialOpensHere('cookie')
      return saveMiniMaxSessionCookieCredential(rateLimits, cookie)
    }
  }),
  defineMethod({
    name: 'accounts.minimaxClearSessionCookie',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _,
      { runtime }
    ): Promise<RpcResultByMethod['accounts.minimaxClearSessionCookie']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      return clearMiniMaxSessionCookieCredential(rateLimits)
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanCredentialsStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _,
      { runtime }
    ): Promise<RpcResultByMethod['accounts.zcodePlanCredentialsStatus']> => {
      runtime.parts.host.accounts.requireUsageRateLimits()
      return getZcodePlanCredentialsStatus()
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanSaveApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: UsageCredentialApiKeyParams,
    handler: async (
      { apiKey },
      { runtime }
    ): Promise<RpcResultByMethod['accounts.zcodePlanSaveApiKey']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      await assertZcodePlanApiKeyOpensHere()
      return saveZcodePlanApiKeyCredential(rateLimits, apiKey)
    }
  }),
  defineMethod({
    name: 'accounts.zcodePlanClearApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _,
      { runtime }
    ): Promise<RpcResultByMethod['accounts.zcodePlanClearApiKey']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      return clearZcodePlanApiKeyCredential(rateLimits)
    }
  }),
  defineMethod({
    name: 'accounts.deepseekCredentialsStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (
      _,
      { runtime }
    ): Promise<RpcResultByMethod['accounts.deepseekCredentialsStatus']> => {
      runtime.parts.host.accounts.requireUsageRateLimits()
      return getDeepSeekCredentialsStatus()
    }
  }),
  defineMethod({
    name: 'accounts.deepseekSaveApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: UsageCredentialApiKeyParams,
    handler: async (
      { apiKey },
      { runtime }
    ): Promise<RpcResultByMethod['accounts.deepseekSaveApiKey']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      await assertDeepSeekApiKeyOpensHere()
      return saveDeepSeekApiKeyCredential(rateLimits, apiKey)
    }
  }),
  defineMethod({
    name: 'accounts.deepseekClearApiKey',
    permission: 'accounts-admin',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_, { runtime }): Promise<RpcResultByMethod['accounts.deepseekClearApiKey']> => {
      const rateLimits = runtime.parts.host.accounts.requireUsageRateLimits()
      return clearDeepSeekApiKeyCredential(rateLimits)
    }
  })
] as const
