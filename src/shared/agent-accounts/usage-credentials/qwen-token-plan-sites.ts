import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

/** QwenCloud Token Plan consoles share provider ID qwen-token-plan; only the international site is wired today. */
export type QwenTokenPlanSite = 'intl'

export type QwenTokenPlanSiteConfig = {
  consoleHost: string
  gatewayHost: string
  /** Page the console itself uses for the plan; sent as the request Referer and feURL. */
  dashboardUrl: string
  region: string
  commodityCode: string
  consoleSite: string
}

export const QWEN_TOKEN_PLAN_SITES: Record<QwenTokenPlanSite, QwenTokenPlanSiteConfig> = {
  intl: {
    consoleHost: 'home.qwencloud.com',
    gatewayHost: 'cs-data.qwencloud.com',
    dashboardUrl: 'https://home.qwencloud.com/billing/subscription/token-plan-individual',
    region: 'ap-southeast-1',
    commodityCode: 'sfm_tokenplansolo_public_intl',
    consoleSite: 'QWENCLOUD'
  }
}

export type QwenTokenPlanCredentialsStatus = {
  /** True when a console Cookie header is saved on this host; its value never leaves main. */
  cookieConfigured: boolean
  cookieProtection: SecretAtRestProtection | null
  /** Set when the saved file cannot be opened here; 'sealed-elsewhere' means desktop vs orcad mismatch. */
  cookieUnreadable?: 'sealed-elsewhere' | 'unreadable'
  /** True when host details could not be read from an older host. */
  detailsUnavailable?: boolean
}
