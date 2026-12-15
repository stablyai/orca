import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from './managed-account-types'

export type HostAccountSignInProvider = 'claude' | 'codex' | 'github'
/** Providers whose sign-in adds a managed account; GitHub signs the host's gh in instead. */
export type ManagedHostAccountSignInProvider = Exclude<HostAccountSignInProvider, 'github'>

/** The GitHub login a host's `gh` signed in as. */
export type GitHubHostSignInResult = { login: string | null }

export type HostAccountSignInPhase =
  | 'starting'
  | 'waiting'
  | 'verifying'
  | 'signedIn'
  | 'failed'
  | 'cancelled'

/** What a login running on the host asks of the person on another device. */
export type HostAccountSignInPrompt = {
  url: string
  /** The one-time device code (Codex, GitHub), typed into that page. */
  userCode: string | null
  /** Claude shows a code after sign-in that has to come back to the host. */
  needsCode: boolean
}

/** How a login running on the host reaches the person signing in elsewhere. */
export type HostAccountSignInChannel = {
  signal: AbortSignal
  onPrompt: (prompt: HostAccountSignInPrompt) => void
  /** The code the person pasted back; rejects if the flow ends first. */
  nextCode: () => Promise<string>
}

/** One sign-in as the host reports it to the client that started it. */
export type HostAccountSignInStatus = {
  flowId: string
  provider: HostAccountSignInProvider
  revision: number
  phase: HostAccountSignInPhase
  prompt?: HostAccountSignInPrompt
  /** English text; older clients show it as-is. */
  error?: string
  /** Set when `error` is Topo's own HOST_ACCOUNT_SIGN_IN_FAILURE_COPY or HOST_COPY text; absent from older hosts. */
  errorCode?: string
  errorParams?: Record<string, string>
  claude?: ClaudeRateLimitAccountsState
  codex?: CodexRateLimitAccountsState
  github?: GitHubHostSignInResult
}

// One English table for sign-in failures Topo names itself; the login's own errors stay uncoded.
export const HOST_ACCOUNT_SIGN_IN_FAILURE_COPY = {
  ownerSilent: 'The device that started this sign-in stopped answering.',
  superseded: 'An account change on this host stopped the sign-in. Start it again.',
  noPrompt:
    "The server's login command didn't show a sign-in link within a minute. Update Topo on the server, then try again."
} as const

export type HostAccountSignInFailureCode = keyof typeof HOST_ACCOUNT_SIGN_IN_FAILURE_COPY

/** How long a host keeps a sign-in nobody asks about: as long as Claude's own login waits, since a phone on
 *  the sign-in page is suspended and can't ask. Older hosts end it after 90 s. */
export const HOST_ACCOUNT_SIGN_IN_OWNER_SILENCE_MS = 10 * 60_000

export const HOST_ACCOUNT_SIGN_IN_SETTLED_PHASES: ReadonlySet<HostAccountSignInPhase> = new Set([
  'signedIn',
  'failed',
  'cancelled'
])

// Why a fixed list: the host publishes this page and the client opens it, so neither trusts the other.
const SIGN_IN_PAGE_HOSTS: Record<HostAccountSignInProvider, ReadonlySet<string>> = {
  claude: new Set(['claude.com', 'claude.ai']),
  codex: new Set(['auth.openai.com']),
  github: new Set(['github.com'])
}

/** Whether `url` is an https page of the provider's own sign-in host. */
export function isHostAccountSignInPage(provider: HostAccountSignInProvider, url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && SIGN_IN_PAGE_HOSTS[provider].has(parsed.hostname)
  } catch {
    return false
  }
}
