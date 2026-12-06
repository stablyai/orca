import {
  QWEN_TOKEN_PLAN_SITES,
  type QwenTokenPlanSite
} from '../../../../shared/agent-accounts/usage-credentials/qwen-token-plan-sites'

// QwenCloud has no public usage API: these are the console's own gateway calls (product sfm_bailian).
export const QWEN_TOKEN_PLAN_USAGE_API = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage'
export const QWEN_TOKEN_PLAN_SUBSCRIPTION_API =
  'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/subscription'
export const QWEN_TOKEN_PLAN_PRODUCT = 'sfm_bailian'
export const QWEN_TOKEN_PLAN_ACTION = 'IntlBroadScopeAspnGateway'

export function qwenTokenPlanUserInfoUrl(site: QwenTokenPlanSite): string {
  return `https://${QWEN_TOKEN_PLAN_SITES[site].consoleHost}/tool/user/info.json`
}

export function qwenTokenPlanGatewayUrl(site: QwenTokenPlanSite, api: string): string {
  const query = new URLSearchParams({
    action: QWEN_TOKEN_PLAN_ACTION,
    product: QWEN_TOKEN_PLAN_PRODUCT,
    api,
    _v: 'undefined'
  })
  return `https://${QWEN_TOKEN_PLAN_SITES[site].gatewayHost}/data/api.json?${query}`
}

/** The cookie may only travel to the site's two console hosts over HTTPS on 443. */
export function isAllowedQwenTokenPlanUrl(url: string, site: QwenTokenPlanSite): boolean {
  try {
    const parsed = new URL(url)
    const config = QWEN_TOKEN_PLAN_SITES[site]
    return (
      parsed.protocol === 'https:' &&
      (parsed.port === '' || parsed.port === '443') &&
      (parsed.hostname === config.consoleHost || parsed.hostname === config.gatewayHost)
    )
  } catch {
    return false
  }
}
