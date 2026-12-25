import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

/** GLM Coding Plan sites share provider ID zcode: international Z.AI and mainland BigModel. */
export type ZcodePlanSite = 'zai' | 'bigmodel'

export const ZCODE_PLAN_SITE_BASE_URLS: Record<ZcodePlanSite, string> = {
  zai: 'https://api.z.ai',
  bigmodel: 'https://open.bigmodel.cn'
}

export const ZCODE_PLAN_SITE_CONSOLE_URLS: Record<ZcodePlanSite, string> = {
  zai: 'https://z.ai/manage-apikey',
  bigmodel: 'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys'
}

/** One saved plan as exposed to clients; the key never leaves the host. */
export type ZcodePlanSummary = {
  id: string
  label: string
  site: ZcodePlanSite
  protection: SecretAtRestProtection | null
  unreadable?: 'sealed-elsewhere' | 'unreadable'
}

export type ZcodePlanCredentialsStatus = {
  /** Saved plans in order; the first feeds the primary usage slot. Absent on older hosts. */
  plans?: ZcodePlanSummary[]
  detailsUnavailable?: boolean
  apiKeyConfigured: boolean
  zcodeCliConfigured: boolean
  apiKeyProtection: SecretAtRestProtection | null
  /** Set when the saved file cannot be used here; 'sealed-elsewhere' means the other Orca app
   *  on that machine (desktop vs orcad) saved it. */
  apiKeyUnreadable?: 'sealed-elsewhere' | 'unreadable'
}
