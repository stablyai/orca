export type ProviderCliStatus = {
  installed: boolean
  authenticated: boolean
  fromWslCache?: boolean
  authRetryAt?: number
  authUnconfirmed?: true
  authTimedOut?: boolean
}

export type PreflightStatus = {
  git: { installed: boolean }
  gh: ProviderCliStatus
  // Optional for older git/gh-only clients; GitLab consumers gate on authenticated.
  glab?: ProviderCliStatus
  bitbucket?: { configured: boolean; authenticated: boolean; account: string | null }
  azureDevOps?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    tokenConfigured: boolean
  }
  gitea?: {
    configured: boolean
    authenticated: boolean
    account: string | null
    baseUrl: string | null
    baseUrlFromEnv?: boolean
    tokenConfigured: boolean
    /** The login shell was still starting, so its exports are missing here: ask again. */
    loginShellPending?: boolean
  }
}
