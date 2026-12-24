import type { RelayedClientAudience } from '../../../shared/remote-runtime/relay/relayed-client-audience'
import type { ManagedOrcadDeploymentSummary } from '../../../shared/execution-host/managed-orcad-execution-host'
import type { EphemeralVmHostLifecycle } from '../../../shared/execution-host/execution-host-health'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { RuntimeEnvironmentSource } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { SshConnectionState } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { BrowserPageCreationPlacement } from '../../../shared/browser/client-hosting/browser-client-host-placement'
import type { RelayLink, RelayedPhone } from './mobile-desktop-relay-link'

export type MobileDesktopRelayHost = {
  environmentId: string
  // Pairing revision and runtime identity; delegated grants from another fence are never reused.
  fence: string
  pairingRevision?: number
  /** Set when the opening request waited for a recipe VM wake that re-paired the server onto
   *  `pairingRevision`: a retirement for that re-pair does not end the link that asked for it. */
  wokenByOpening?: true
  // The desktop's own runtime-scope pairing; the relay swaps in a phone's delegated token.
  pairing: PairingOffer
}

/** Desktop sidebar view of a configured server, without contacting it. */
export type MobileDesktopRelayHostListing = {
  id: string
  name: string
  source?: RuntimeEnvironmentSource
  orcadDeployment?: ManagedOrcadDeploymentSummary | null
  /** This desktop's own WSL host's distro; absent for any other server. */
  wslDistro?: string
  pairingRevision: number
  runtimeId: string | null
  /** The desktop's own device id on that server, as pairing recorded it. */
  pairedDeviceId?: string
  /** Last verified store identity of that server, retained offline across desktop restarts. */
  installationId?: string
  /** This desktop's own WSL host, confirmed stopped: only the desktop may start it. */
  stoppedOnDesktop?: true
  /** This desktop's own WSL host, not connected here (yet unconfirmed stopped). */
  unavailableOnDesktop?: true
  /** This desktop's own WSL host, stopped idle by Orca: only a person's call wakes it. */
  idleOnDesktop?: true
}

/** Bound calls and reject stale pairing/runtime identity via expected. */
export type MobileDesktopRelayCallOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  expected?: Pick<MobileDesktopRelayHostListing, 'pairingRevision' | 'runtimeId'>
  /** This desktop's own read (a cache refresh), not a client's: it never wakes a WSL host Orca
   *  stopped idle, nor counts as use of it (E9). */
  background?: boolean
  /** Who a refusal is worded for, when a link's own client is not a phone. Wording only. */
  audience?: RelayedClientAudience
}

export type MobileDesktopRelayHosts = {
  /** Last-known server statuses and SSH targets identifying their underlying hosts. */
  list: () => MobileDesktopRelayListing | Promise<MobileDesktopRelayListing>
  /** Whether the id names one of this desktop's own WSL hosts: the only servers a paired
   *  desktop/web client is relayed to. Absent means none is. */
  isOwnWslHost?: (environmentId: string) => Promise<boolean>
  /** Every saved server, a WSL host this desktop has not started too. */
  configuredIds?: () => Promise<readonly string[]>
  /** Null when the id names no configured server; a phone-supplied endpoint is never used. */
  /** `openingMethod`: the request that needs the server, which may wake a recipe VM behind it. */
  resolve: (
    environmentId: string,
    openingMethod?: string,
    signal?: AbortSignal,
    /** Its client tagged the opening request a poll: it never wakes a WSL host Orca stopped idle. */
    openingBackground?: boolean,
    /** Who a refusal is worded for: `computer` is a paired desktop/web client, not a phone. */
    audience?: RelayedClientAudience,
    /** Its client says a person asked: a WSL host whose distro runs may be reconnected for it. */
    personAsked?: boolean
  ) => Promise<MobileDesktopRelayHost | null>
  /** Where a recipe VM behind this server stands, for a request that opens a workspace. */
  serverStateForOpening?: (
    environmentId: string
  ) => 'up' | 'waking' | 'asleep' | Promise<'up' | 'waking' | 'asleep'>
  /** How many times the user has disconnected this server: a link still preparing when it changes
   *  must not open, even if something reconnected the server since. */
  userDisconnects?: (environmentId: string) => number
  call: (
    host: Pick<MobileDesktopRelayHost, 'environmentId'>,
    method: string,
    params: unknown,
    options?: MobileDesktopRelayCallOptions
  ) => Promise<RuntimeRpcResponse<unknown>>
  /** Enforces the desktop's client-held update policy on relayed updater.check / download / install calls. */
  enforceUpdaterPolicy?: (options: {
    host: MobileDesktopRelayHost
    method: 'updater.check' | 'updater.download' | 'updater.install'
    params: unknown
    signal?: AbortSignal
  }) => Promise<
    | { kind: 'forward'; params: unknown }
    | { kind: 'respond'; response: RuntimeRpcResponse<unknown> }
  >
  /** Loads lazy policy rewriting before sending status.get / updater.getStatus when team policy is active. */
  prepareRelayedStatus?: () => Promise<void>
  /** Applies desktop team update policy to relayed status.get replies (e.g. manual downgrade for older hosts). */
  rewriteRelayedStatus?: (result: Record<string, unknown>) => boolean
  /** Applies desktop team update policy to relayed updater.getStatus replies. */
  rewriteRelayedUpdaterStatus?: (result: Record<string, unknown>) => boolean
  /** Whether this desktop renders the page itself as a client-placed page of that server. */
  hostsBrowserPage: (environmentId: string, browserPageId: string) => boolean
  /** Active desktop browser host, used only after the delegated phone is admitted on the server. */
  browserHostClientId?: (environmentId: string) => string | null
  prepareBrowserHost?: (
    host: MobileDesktopRelayHost,
    enabled: boolean
  ) => Promise<BrowserPageCreationPlacement>
  onEnvironmentRetired: (listener: (environmentId: string) => void) => () => void
  onStatusChanged: (
    listener: (contact?: { environmentId: string; inContact: boolean }) => void
  ) => () => void
  /** The saved server list was edited (added, renamed, removed), here or by the CLI. */
  onCatalogChanged?: (listener: () => void) => () => void
  /** A recipe VM lifecycle record changed (suspend, wake, cleanup); does not probe hosts. */
  onVmStateChanged?: (listener: () => void) => () => void
  /** Windowless server events: onChange fires on ready, catalog changes and reconnect replay.
   * catalog is false only for worktreesChanged; repo/project-group writes never emit that event alone. */
  watchChanges: (
    host: Pick<MobileDesktopRelayHost, 'environmentId'>,
    expected: NonNullable<MobileDesktopRelayCallOptions['expected']>,
    callbacks: {
      onChange: (change: { catalog: boolean }) => void
      /** An agent row changed: worktreeRowsChanged or agentListChanged. */
      onRowsChanged?: () => void
      onClose: () => void
    }
  ) => MobileDesktopRelayHostWatch | Promise<MobileDesktopRelayHostWatch>
  /** The server's notifications stream (every event it sends phones); absent where main can't open one. */
  watchNotices?: (
    host: Pick<MobileDesktopRelayHost, 'environmentId'>,
    expected: NonNullable<MobileDesktopRelayCallOptions['expected']>,
    callbacks: { onEvent: (event: unknown) => void; onClose: () => void }
  ) => Promise<MobileDesktopRelayHostWatch>
}

export type MobileDesktopRelayHostWatch = {
  close: () => void
  /** False after close, stream end or transport replacement, even without onClose. */
  current: () => boolean
}

export type MobileDesktopRelayListing = {
  environments: MobileDesktopRelayHostListing[]
  statusByEnvironmentId: ReadonlyMap<string, RuntimeEnvironmentStatus>
  sshTargetLabels: ReadonlyMap<string, string>
  sshConnectionStates: ReadonlyMap<string, SshConnectionState>
  ephemeralVmHosts?: readonly EphemeralVmHostLifecycle[]
}

export function relayedStatusRewriter(
  hosts: Pick<MobileDesktopRelayHosts, 'rewriteRelayedStatus' | 'rewriteRelayedUpdaterStatus'>,
  method: string
): ((result: Record<string, unknown>) => boolean) | undefined {
  return method === 'status.get'
    ? hosts.rewriteRelayedStatus
    : method === 'updater.getStatus'
      ? hosts.rewriteRelayedUpdaterStatus
      : undefined
}

export async function enforceRelayedUpdaterFrame(
  hosts: Pick<MobileDesktopRelayHosts, 'enforceUpdaterPolicy' | 'prepareRelayedStatus'>,
  host: MobileDesktopRelayHost,
  request: { id: string; method: string },
  frame: string,
  link: {
    abortController: RelayLink['abortController']
    replies: Pick<RelayLink['replies'], 'text'>
  },
  phone: Pick<RelayedPhone, 'reply'>,
  isCurrent: () => boolean
): Promise<string | null> {
  const { signal } = link.abortController
  if (!isCurrent() || signal.aborted) {
    return null
  }
  if (request.method === 'status.get' || request.method === 'updater.getStatus') {
    await hosts.prepareRelayedStatus?.()
    return frame
  }
  if (
    (request.method !== 'updater.check' &&
      request.method !== 'updater.download' &&
      request.method !== 'updater.install') ||
    !hosts.enforceUpdaterPolicy
  ) {
    return frame
  }
  const parsedValue: unknown = JSON.parse(frame)
  if (!parsedValue || typeof parsedValue !== 'object' || Array.isArray(parsedValue)) {
    return frame
  }
  const parsed: Record<string, unknown> = { ...parsedValue }
  const decision = await hosts.enforceUpdaterPolicy({
    host,
    method: request.method,
    params: parsed.params,
    signal
  })
  if (!isCurrent() || signal.aborted) {
    return null
  }
  if (decision.kind === 'respond') {
    const formatted = link.replies.text(JSON.stringify({ ...decision.response, id: request.id }))
    if (formatted) {
      phone.reply(formatted.frame, formatted.method)
    }
    return null
  }
  if (decision.params === undefined) {
    delete parsed.params
  } else {
    parsed.params = decision.params
  }
  return JSON.stringify(parsed)
}
