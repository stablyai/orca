/** The `factory host <verb>` contract. Adapters translate their multiplexer into these neutral types. */
export const HOST_KINDS = ['herdr', 'rex', 'haive', 'orca'] as const
export type HostKind = (typeof HOST_KINDS)[number]

export const HOST_AGENT_STATUSES = ['idle', 'working', 'blocked', 'done', 'unknown'] as const
export type HostAgentStatus = (typeof HOST_AGENT_STATUSES)[number]

export type HostAgent = {
  paneId: string
  seatId: string
  name: string | null
  /** The host's agent CLI label, such as `claude`. */
  kind: string | null
  cwd: string | null
  status: HostAgentStatus
  /** False when the pane exists but its agent process has exited. */
  alive: boolean
  /** The agent CLI's own conversation, when the host reports it. */
  session?: HostAgentSession
  /** The pane's execution host; absent when the multiplexer only runs on this machine. */
  host?: string
}

export type HostAgentSession = { kind: 'id' | 'path'; value: string }

/** The machine a worker runs on: this one, or a saved SSH runner (`ssh:<target-id>`, percent-encoded). */
export type HostPlacement = 'local' | `ssh:${string}`

export type HostRunner = { id: HostPlacement; label: string }

/** A seat is one workspace of the multiplexer. */
export type HostSeat = {
  id: string
  label: string
  paneCount: number
  focused: boolean
  /** The seat's execution host; absent when the multiplexer does not report one. */
  host?: string
}

export type HostLocation = {
  kind: HostKind
  session: string | null
  seatId: string | null
  paneId: string | null
  /** Whether this process runs inside a pane of the host. */
  inside: boolean
  /** Whether the host answered the probe. */
  reachable: boolean
}

export type HostStartRequest = {
  paneId: string
  name: string
  args: readonly string[]
  /** Refused unless the pane's seat is on this machine. */
  host?: HostPlacement
}

export type HostStartResult = 'running' | 'awaiting-input'

export type HostWaitRequest = {
  target: string
  until: readonly HostAgentStatus[]
  timeoutMs?: number
}

export type HostErrorKind = 'invalid-argument' | 'unavailable' | 'timeout' | 'output' | 'failed'

export class HostError extends Error {
  constructor(
    readonly kind: HostErrorKind,
    message: string,
    /** The host's own error code, such as `agent_not_found`. */
    readonly code: string | null = null
  ) {
    super(message)
    this.name = 'HostError'
  }
}

/** `target` is an agent name or a pane ID. */
export type HostAdapter = {
  /** Ends the pane and whatever runs in it. */
  close: (paneId: string) => Promise<void>
  readonly kind: HostKind
  /** Read-only: opens and changes nothing. */
  where: () => Promise<HostLocation>
  agents: () => Promise<HostAgent[]>
  seats: () => Promise<HostSeat[]>
  start: (request: HostStartRequest) => Promise<HostStartResult>
  tell: (target: string, text: string) => Promise<void>
  /** Stops the agent's current turn and leaves its session open. */
  interrupt: (target: string) => Promise<void>
  wait: (request: HostWaitRequest) => Promise<HostAgentStatus>
  focus: (target: string) => Promise<void>
}

export type FactorySeatMetadata = {
  seat: HostKind | null
  pane: string | null
}

export function isHostKind(value: string): value is HostKind {
  return HOST_KINDS.some((kind) => kind === value)
}

/** Reads the multiplexer-neutral variables the engine sets in every seat. */
export function readFactorySeatMetadata(env: NodeJS.ProcessEnv): FactorySeatMetadata {
  const seat = env.FACTORY_SEAT ?? ''
  return { seat: isHostKind(seat) ? seat : null, pane: env.FACTORY_PANE || null }
}
