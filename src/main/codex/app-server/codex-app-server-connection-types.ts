import type { AgentSessionLaunchedAccountRoute } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'

export type CodexLaunchAccountBinding = {
  route: AgentSessionLaunchedAccountRoute
  accountId?: string
  codexHome: string | null
}

export type CodexAppServerServerRequest = {
  id: number | string
  method: string
  params: unknown
}

export type CodexAppServerExit = {
  expected: boolean
  endedBy?: 'protocol' | 'stdin'
  code?: number | null
  signal?: NodeJS.Signals | null
  ownerLost?: true
  inputAtExit?: ProviderInputAtExit
  inputFailed?: true
  relayStop?: ProviderRelayStopReason
}

export type CodexAppServerConnectionHandlers = {
  sharedServer?: boolean
  onNotification?: (method: string, params: unknown) => void
  onServerRequest?: (request: CodexAppServerServerRequest) => void
  onUnhandledFrame?: (kind: string, payload: unknown) => void
  /** Called from `notify('initialized')` on a live connection, before any kept-server return. */
  onInitialized?: () => void
  /** Root exit, reported once; expected if close began, including after an unproven close. */
  onExit?: (error: Error, exit?: CodexAppServerExit) => void
  /** No later request can run; process exit proof may still be pending. */
  onClose?: (error: Error) => void
  /** Awaited once the child has a pid and before the handshake; a rejection reaps the child. */
  onSpawned?: (pid: number) => Promise<void>
}

export type CodexAppServerRequestOptions = {
  timeoutMs?: number | null
  onRequestId?: (id: number) => void
  onReply?: (result?: unknown) => void
}

export type CodexAppServerConnection = {
  readonly pid: number | undefined
  /** The launcher's watcher process, when the launch reported one. */
  readonly watcherPid?: number
  /** Shared leases receive skill invalidations even while notification delivery is paused. */
  readonly skillGeneration?: number
  readonly closed: boolean
  /** First exit or transport error observed on this connection, even while stdout still drains. */
  readonly exitError?: Error | null
  request: (
    method: string,
    params?: Record<string, unknown>,
    /** `timeoutMs` null: no deadline; the caller bounds the wait. */
    options?: CodexAppServerRequestOptions
  ) => Promise<unknown>
  notify: (method: string, params?: Record<string, unknown>) => void
  /** False when the reply was not handed to the child: it is gone or its input is closed. */
  respond: (id: number | string, result: unknown) => boolean
  respondWithError: (id: number | string, code: number, message: string) => void
  /** Stops provider stdout at a record boundary while a durable sink drains. */
  pauseReading?: () => void
  /** Continues with any records retained from the chunk that triggered the pause. */
  resumeReading?: () => void
  /** Resolves true only after the child emitted `exit` or `close`; false is unproven. */
  close: () => Promise<boolean>
  captureBeforeDelete?: () => Promise<void>
  /** Shared servers only: lets go of a thread this chat opened and no longer wants. */
  abandon?: (threadId: string) => void
  /** Prevents new chats from joining an outdated shared server; no-op on dedicated connections.
   *  `stuckThreadId`: a thread whose file that server holds until it exits. */
  markOutdated?: (stuckThreadId?: string) => void
  /** Drains a shared server whose in-memory auth is stale and marks siblings for auth retirement. */
  markAuthRetired?: () => void
  /** True once this connection's shared server had its auth retired. */
  readonly authRetired?: boolean
  /** The app-server's latest auth result, from any chat on it, was a 401. */
  lastTurnSignedOut?: boolean
  /** The last close's separate root and workload observations. */
  readonly closeResult?: ProviderProcessCloseResult | null
  /** The root exited, but the forced kill of its process tree could not prove the tree gone. */
  readonly processTreeUnproven?: boolean
  /** The proven launch account binding of the server serving this connection, when pooled. */
  readonly launchAccount?: CodexLaunchAccountBinding
  /** Key of the login its app-server started on (see `readCodexLaunchLoginKey`); null: unknown. */
  readonly launchLogin?: Promise<string | null>
  /** Present when the terminal daemon runs this app-server for the chat. */
  readonly relay?: {
    /** Stable per-app-server daemon relay id, preserved across Orca restarts while the server lives. */
    readonly relayId?: string
    /** It kept running from before this app started; its thread is already loaded and live. */
    readonly reattached: boolean
    /** The app-server runs for this chat alone, so every thread it loads is one of the chat's. */
    readonly ownServer: boolean
    /** Lets the kept output through once the chat can route it; settles once all is handed on. */
    releaseOutput: () => Promise<void>
    /** Kept output isn't all handed on yet, though answers to new requests already pass it. */
    holdsOutput?: () => boolean
    /** Work the daemon saw end while no app was attached, keyed per marker group. */
    endedWork: () => Record<string, string[][]> | undefined
    /** Work the daemon carried open across the restart, keyed per marker group. */
    openWork: () => Record<string, string[][]> | undefined
    /** Reattach only: gives the agent back to the daemon, unread output kept, for a later open. */
    keep?: () => Promise<void>
    /** The daemon seq of the frame being handled now (read inside a handler); null when unknown. */
    recordSeq?: () => number | null
    /** A kept run rebuilt from Codex (a shared server's): history catch-up, then its running state. */
    rebuilt?: boolean
    /** A shared server's helper thread found at reopen goes to this chat, so its later frames reach
     *  it; false while another chat owns it. */
    claimHelper?: (threadId: string) => boolean
    /** Whether another chat on the shared server owns this thread. */
    heldByOther?: (threadId: string) => boolean
    heldThreads?: () => ReadonlySet<string>
    /** What each thread read here was spawned by (null: not a spawned agent), shared by every chat
     *  on the server; it never changes once Codex starts the thread. */
    spawnSources?: CodexThreadSpawnSources
    /** The last seq of this attach's replay (lines the daemon spooled before it); 0 when none. */
    replayThrough?: () => number
    /** True while dispatching a notification replayed from pre-attach daemon output on a shared server. */
    replaying?: () => boolean
    /** Handed (or being handed) to its daemon: an exit reported now is no observation of it. */
    handedOff?: () => boolean
    /** Relay connection dropped before proving the remote process exited. */
    outcomeLost?: () => boolean
    /** See `StructuredAgentSessionAdapter.keptLaunchOutgrown`; present on a reattached app-server. */
    launchOutgrown?: (
      toolsOutdated: boolean,
      owesWork: () => Promise<boolean>
    ) => Promise<boolean | 'pending' | undefined>
    /** Flushes and acks a reattached replay before replacing the process; false when still pending. */
    settleReplayForOutgrown?: () => Promise<boolean>
  }
}
import type { ProviderInputAtExit } from '../../provider-process/provider-child'
import type { ProviderRelayStopReason } from '../../provider-process/managed-provider-process'
import type { ProviderProcessCloseResult } from '../../provider-process/provider-process-close'

export type CodexThreadSpawnSource = { parentThreadId: string; label: string | null } | null
export type CodexThreadSpawnSources = {
  get: (threadId: string) => CodexThreadSpawnSource | undefined
  /** The known source, else the read in flight for it, else `load`'s (given the ms left before
   *  `until`); undefined when that failed. */
  read: (
    threadId: string,
    until: number,
    load: (remainingMs: number) => Promise<CodexThreadSpawnSource>
  ) => Promise<CodexThreadSpawnSource | undefined>
}
