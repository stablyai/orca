import type { CopilotAccountStatus } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  normalizeGitHubHost,
  readCopilotCliLogin,
  readCopilotCliUserCache
} from './copilot-cli-config'
import { formatCopilotPlanType } from './copilot-usage-mapping'

// Why a side table: mismatch provenance is observed by the usage fetcher but read by this Settings-only status read.
const lastObservedGhMismatch = new Map<string, string>()

export function copilotProvenanceKey(host: string, login: string): string {
  return `${host}:${login.toLowerCase()}`
}

export function noteGhMismatch(provenanceKey: string, ghLogin: string): void {
  lastObservedGhMismatch.set(provenanceKey, ghLogin)
}

export function forgetGhMismatch(provenanceKey: string): void {
  lastObservedGhMismatch.delete(provenanceKey)
}

/** Local-only account status read for Settings so opening Accounts never double-spawns `gh`. */
export async function getCopilotAccountStatus(): Promise<CopilotAccountStatus> {
  const cliLogin = await readCopilotCliLogin()
  const host = normalizeGitHubHost(cliLogin?.host)
  const cliCache = await readCopilotCliUserCache(cliLogin?.login ?? null, {
    expectedHost: cliLogin ? host : null
  })
  const login = cliLogin?.login ?? cliCache?.response.login ?? null
  if (!login) {
    return {
      signedIn: false,
      login: null,
      host: null,
      planType: null,
      source: null,
      mismatchLogin: null,
      error: null
    }
  }
  return {
    signedIn: true,
    login,
    host,
    planType: formatCopilotPlanType(cliCache?.response),
    source: cliCache ? 'cli-cache' : 'config',
    mismatchLogin: lastObservedGhMismatch.get(copilotProvenanceKey(host, login)) ?? null,
    error: null
  }
}
