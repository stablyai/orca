import type { ClaudeHostRunningSessionsMove } from '../managed-account-types'

/** Long enough to answer the macOS keychain's access or unlock dialog, which reading agy's login
 *  can raise. */
export const ANTIGRAVITY_KEYCHAIN_PROMPT_WAIT_MS = 60_000
/** Clients wait this long for an account action that may read agy's login. */
export const ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS = ANTIGRAVITY_KEYCHAIN_PROMPT_WAIT_MS + 30_000

export type AntigravityAccountSummary = {
  id: string
  email: string | null
  /** The name the user gave this account; the email stays its sign-in identity. */
  displayName?: string
  subject: string | null
  authMethod: string
  createdAt: number
  updatedAt: number
  /** Redacted dedicated proxy for display (e.g. "socks5h://***:***@1.2.3.4:1080"). Never contains plaintext credentials. */
  proxyDisplay?: string
  /** True when the stored proxy URL includes username/password credentials. */
  proxyHasCredentials?: true
  /** Semicolon-separated custom bypass rules (loopback is always added automatically). */
  proxyBypassRules?: string
  /** True when a stored proxy value failed validation; launches for this account fail closed until fixed or cleared. */
  proxyInvalid?: true
}

export type AntigravityAccountState = {
  accounts: AntigravityAccountSummary[]
  activeAccountId: string | null
  currentAccount: {
    email: string | null
    subject: string | null
    authMethod: string
    identityKnown: boolean
    /** agy is signed in, but Orca hasn't read which account since its login last changed: that
     *  read may ask for keychain access, so only `accounts.antigravityReadCurrent` makes it. The
     *  other fields are empty and no saved account is active. Absent from older hosts. */
    unread?: true
    /** When agy's stored access token expired. agy renews it on its next run with its refresh
     *  token, so on its own this doesn't mean signed out. Absent while it still works, when agy
     *  saved no expiry, and from older hosts. */
    expiredAt?: number
    /** How long until the stored access token expires, by the host's clock when it answered;
     *  absent once expired, and like `expiredAt`. */
    expiresIn?: number
    /** With either time: the login has no refresh token, so agy can't renew it. */
    cannotRefresh?: true
  } | null
  selectedAccountId: string | null
  /** New agy launches put the selected account back when another saved one took agy's login.
   *  Absent from older hosts, Windows and WSL, where a moved login stays as it is. */
  restoresSelectionAtLaunch?: true
  /** Host only: new chats run on agy and its signed-in account; false runs them elsewhere, or on a
   *  signed-out agy (`chatAgySignedOut`). Absent from older hosts and WSL. */
  chatUsesAgy?: boolean
  /** That agy's version, when new chats run on it. */
  chatAgyVersion?: string
  /** Host only: whether agy is where new chats look for it (PATH, then Google's install folders).
   *  Orca doesn't install it. Absent from older hosts, WSL, and a host that didn't answer in time. */
  agyInstalled?: boolean
  /** Host only: new chats run on agy, which isn't signed in yet. Absent from older hosts and WSL. */
  chatAgySignedOut?: boolean
  /** Where new Google-account chats run, as the route answered: agy, or Orca's server sign-in.
   *  Absent when the saved method isn't Google account, the route didn't answer in time, on older
   *  hosts and on WSL; Settings shows the Google sign-in choice only where it is present. */
  chatGoogleSignInInUse?: 'agy' | 'orca'
  /** Host only: new Gemini API key chats run on agy (in a home Orca owns) with the
   *  method and credential saved here. Absent from older hosts, which run them on the server. */
  chatKeyOnAgy?: boolean
  /** Host only: agy launches with AGY_ADC_AUTH, so it signs in with gcloud and leaves its Google
   *  login unrefreshed. Absent when unset and from older hosts. */
  agyAdcAuth?: true
  /** WSL only: concrete distro that served the request (resolves "default distro" targets). */
  resolvedWslDistro?: string
}

export const ANTIGRAVITY_CHAT_SIGN_IN_PHASES = [
  'starting',
  'waiting',
  // Google's answer is with the server, and a session on it checks that the sign-in works.
  'verifying',
  'signedIn',
  'failed',
  'cancelled',
  'expired'
] as const

export type AntigravityChatSignInIntent = 'signIn' | 'changeAccount'

/** Where a chat sign-in flow on the execution host stands; `url` is the Google page to open. */
export type AntigravityChatSignInState = {
  /** Null, with no `url`, for every client but the one that started the flow: only it can act. */
  flowId: string | null
  phase: (typeof ANTIGRAVITY_CHAT_SIGN_IN_PHASES)[number]
  /** The initiating action; absent on older hosts and other clients' flows. */
  intent?: AntigravityChatSignInIntent
  url?: string
  /** agy launched the browser on this host; only a local desktop client skips opening `url`. */
  hostOpenedBrowser?: true
  error?: string
}

/** The server's latest answer on this host: a chat session started, or it asked to sign in.
 *  Unknown until one, after every host start. */
export type AntigravityChatAuth = 'unknown' | 'signedIn' | 'signedOut'

/** This host's chat sign-in, from a host with `accounts.antigravity-chat-sign-in.v1`. */
export type AntigravityChatSignInStatus = {
  revision: number
  auth: AntigravityChatAuth
  /** The latest flow; an ended one stays readable until the next starts. */
  flow: AntigravityChatSignInState | null
}

/** A live agy in one of the host's own terminals, on a saved account other than the selected one. */
export type AntigravityRunningTerminal = {
  ptyId: string
  /** The saved account it runs on; null when none was selected as it started. */
  accountId: string | null
}

/** A host switch of agy's login, with the host's terminals still running agy on another account. */
export type AntigravityAccountSelectionChange = {
  previousAccountId: string | null
  accountId: string
  terminals: AntigravityRunningTerminal[]
  /** The email of each account named here that has one. */
  accountEmails: Record<string, string>
  keepRunning?: true
}

/** `runningTerminals`: for the window that switched, which restarts them itself. `runningSessions`:
 *  what a host did with them by itself. Both absent from older hosts and from switches that moved nothing. */
export type AntigravityAccountSelectResult = AntigravityAccountState & {
  runningTerminals?: AntigravityAccountSelectionChange
  runningSessions?: ClaudeHostRunningSessionsMove
}

export type AntigravityAccountTarget = {
  runtime: 'host' | 'wsl'
  wslDistro?: string | null
}

/** Result of renaming a saved Antigravity account without probing native credentials or chat backends. */
export type AntigravityAccountRenameResult = {
  accountId: string
  displayName: string | null
  /** WSL only: concrete distro that served the request (resolves "default distro" targets). */
  resolvedWslDistro?: string
}

/** Result of updating a saved Antigravity account's dedicated proxy configuration. */
export type AntigravityAccountSetProxyResult = {
  accountId: string
  proxyDisplay: string | null
  proxyHasCredentials?: true
  proxyBypassRules: string | null
  /** WSL only: concrete distro that served the request (resolves "default distro" targets). */
  resolvedWslDistro?: string
}

/** Older hosts return only the accepted flow's id. */
export type AntigravityChatSignInStartResult = {
  flowId: string
  status?: AntigravityChatSignInStatus
}
