import type { RpcRequest } from '../rpc/core'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { RelayedClientAudience } from '../../../shared/remote-runtime/relay/relayed-client-audience'
import { RELAY_REQUEST_NOT_FORWARDED } from '../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import type { RuntimeCapability } from '../../../shared/remote-runtime/protocol/protocol-version'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import {
  PHONE_RELAY_OPEN_BUDGET_MS,
  RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
  RUNTIME_ENVIRONMENT_ASLEEP_MESSAGE,
  RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE,
  RUNTIME_ENVIRONMENT_WAKING_MESSAGE,
  recipeVmWakeIntentFor
} from '../../../shared/remote-runtime/recipe-vm-wake'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayAntigravityCapabilityCache } from './relay-antigravity-generation'
import { PendingRelayedGenerationRegistry } from './relay-generation-cancellation'
import { RelayedPhoneReplies } from './relayed-phone-frames'
import { phoneWakeFor } from '../../wsl/host-lifecycle/connecting/wsl-host-phone-reach'
import { RELAYED_WSL_WAKE_BUDGET_MS } from '../../../shared/remote-runtime/relay/relayed-wsl-wake-budget'
import { relayRefusalCode } from './relayed-access-refusal'

export type OpenedRelayLink = {
  socket: RemoteRuntimePassthroughSocket
  hostToken: string
  host: MobileDesktopRelayHost
}

/** Who a refusal on this link is worded for: a paired desktop/web client is another computer. */
export function relayedClientAudience(
  phone: Pick<RelayedPhone, 'delegatedScope'>
): RelayedClientAudience {
  return phone.delegatedScope === 'runtime' ? 'computer' : 'phone'
}

/** A phone, or (`delegatedScope: 'runtime'`) a paired desktop/web client relayed to a WSL host. */
export type RelayedPhone = {
  delegatedScope?: 'runtime'
  /** Its key in the host's delegated-device sync; the device id unless set. */
  phoneKey?: string
  connectionId: string
  deviceId: string
  deviceToken: string
  clientCapabilities: () => readonly RuntimeCapability[]
  reply: (frame: string, method?: string) => void
  sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => boolean | void
  /** False once its socket closed: a call still being routed then never opens a link. */
  connected?: () => boolean
}

/** What a request's client says of it. */
export type RelayedRequestTags = { idlePassive?: unknown; personAsked?: unknown }
export type RelayedRpcRequest = Pick<RpcRequest, 'id' | 'method' | 'params' | 'binaryChannel'> &
  RelayedRequestTags
export type RelayedRequestAsk = { background: boolean; personAsked: boolean }

export function relayedRequestAsk(tags: RelayedRequestTags): RelayedRequestAsk {
  // Tagged a poll (a catalog load, a status sync): it never wakes the host.
  const background = tags.idlePassive === true
  return { background, personAsked: !background && tags.personAsked === true }
}

export class RelayLink {
  readonly abortController = new AbortController()
  readonly replies: RelayedPhoneReplies
  readonly opened: Promise<OpenedRelayLink>
  readonly antigravityCapabilities: RelayAntigravityCapabilityCache = {}
  readonly pendingGenerations = new PendingRelayedGenerationRegistry()
  /** A runtime client's binary channels this link carries (relayed-binary-lanes.ts). */
  readonly channels = new Set<number>()
  /** The host socket once open: client channel frames are sent on it as they arrive. */
  socket: RemoteRuntimePassthroughSocket | null = null

  constructor(
    readonly environmentId: string,
    readonly phone: RelayedPhone,
    allocateStreamId: () => number,
    open: (link: RelayLink) => Promise<OpenedRelayLink>,
    openBudgetMs = PHONE_RELAY_OPEN_BUDGET_MS
  ) {
    this.setup = relaySetupDeadline(openBudgetMs)
    this.replies = new RelayedPhoneReplies(allocateStreamId)
    this.opened = open(this)
    this.opened.then(
      ({ socket }) => {
        this.socket = socket
      },
      () => {}
    )
  }

  endRequests(error: RemoteRuntimeClientError | null): void {
    for (const [id, { forwarding, method }] of this.replies.takeOpenRequests()) {
      if (!error) {
        continue
      }
      const reply = () => {
        this.phone.reply(
          forwarding?.forwarded === false
            ? notForwardedFailure(id, error, method, this.environmentId)
            : failure(id, relayRefusalCode(error, method), error.message)
        )
      }
      // Queue overflow can close the link inside send. Wait for its admission verdict.
      if (forwarding?.forwarded === false) {
        queueMicrotask(reply)
      } else {
        reply()
      }
    }
  }

  /** Whether this link's preparation has returned, fixing the pairing it opens on: a re-pair after
   *  that retires it. Before it, a recipe VM wake this link's request asked for may re-pair the
   *  server, and the link opens on the new pairing. */
  paired = false
  /** Whether this link is preparing for a request that opens a workspace. */
  private preparingOpen = false
  private retiredWhilePreparing = false
  /** Preparing for a request its client tagged a poll: that open never wakes an idle WSL host. */
  private preparingBackground = false
  /** The first request on this link a person asked for that may reconnect its host. */
  private askedMethod: string | null = null
  /** One deadline for the whole open, from the link's first request: preparation (with any hold,
   *  or a wake of the host), grant sync and the socket. */
  readonly setup: ReturnType<typeof relaySetupDeadline>

  /** Its server was retired (re-paired, removed, disconnected). A paired link ends now; one still
   *  preparing may be waiting on a wake that re-pairs the server, and decides once its
   *  preparation returns (see `prepare`). */
  retire(end: () => void): void {
    // Only a preparation for an open can be waiting on a wake that re-pairs the server.
    if (this.paired || !this.preparingOpen) {
      end()
    } else {
      this.retiredWhilePreparing = true
    }
  }

  /** A feed never reconnects the host, so it must not stand in for a person's later call. */
  private noteAsked(method: string, personAsked: boolean): void {
    if (personAsked && phoneWakeFor(method) !== 'never') {
      this.askedMethod ??= method
    }
  }

  async prepare(
    hosts: Pick<MobileDesktopRelayHosts, 'resolve' | 'userDisconnects'>,
    openingMethod: string,
    { background, personAsked }: RelayedRequestAsk
  ): Promise<MobileDesktopRelayHost | null> {
    this.noteAsked(openingMethod, personAsked)
    this.preparingOpen = recipeVmWakeIntentFor(openingMethod) === 'wake'
    this.preparingBackground = background
    const disconnects = hosts.userDisconnects?.(this.environmentId)
    // An ended link (its phone gone) stops waiting on a VM wake.
    const resolve = (method: string) =>
      hosts.resolve(
        this.environmentId,
        method,
        this.abortController.signal,
        background,
        relayedClientAudience(this.phone),
        ...(this.askedMethod === null ? [] : [true])
      )
    const openedForPerson = this.askedMethod !== null
    const host = await resolve(openingMethod).catch((error: unknown) => {
      // A person's call joined an open that was refused without one: it may reconnect the host.
      if (openedForPerson || this.askedMethod === null || this.abortController.signal.aborted) {
        throw error
      }
      return resolve(this.askedMethod)
    })
    this.abortController.signal.throwIfAborted()
    // Retired while preparing: only the re-pair this link's own open woke is allowed through.
    if (this.retiredWhilePreparing && !host?.wokenByOpening) {
      throw unavailable('The server connection was reset.')
    }
    // A retirement while preparing was skipped (see `paired`); a user's Disconnect still holds,
    // even if the wake's own connect reconnected the server since.
    if (hosts.userDisconnects?.(this.environmentId) !== disconnects) {
      throw unavailable('The server was disconnected on this computer.')
    }
    this.paired = true
    return host
  }

  /** Whether this link may carry a request. One that opens a workspace while the recipe VM behind
   *  this link's server is waking or asleep must not: that server is going or gone. The link then
   *  ends, and the open gets a fresh link whose preparation holds it until the VM is up. */
  async carries(
    method: string,
    hosts: Pick<MobileDesktopRelayHosts, 'serverStateForOpening'>,
    end: (refusal: RemoteRuntimeClientError) => void,
    { background, personAsked }: RelayedRequestAsk
  ): Promise<boolean> {
    this.noteAsked(method, personAsked)
    // A person's call never joins a poll's open: that open refuses rather than wake an idle WSL
    // host, so the call would get a refusal it may wake past. The poll's link ends; the call
    // opens its own, which may wake the host.
    if (!background && !this.paired && this.preparingBackground) {
      end(unavailable('The server connection was reset.'))
      return false
    }
    // A link still preparing for an open is the one this open would get, so it joins that wait.
    if (recipeVmWakeIntentFor(method) !== 'wake' || (!this.paired && this.preparingOpen)) {
      return true
    }
    // Any other link carries it only while the VM behind its server is up.
    const state = (await hosts.serverStateForOpening?.(this.environmentId)) ?? 'up'
    this.abortController.signal.throwIfAborted()
    if (state === 'up') {
      return true
    }
    end(
      state === 'waking'
        ? new RemoteRuntimeClientError(
            RUNTIME_ENVIRONMENT_WAKING_ERROR_CODE,
            RUNTIME_ENVIRONMENT_WAKING_MESSAGE
          )
        : new RemoteRuntimeClientError(
            RUNTIME_ENVIRONMENT_ASLEEP_ERROR_CODE,
            RUNTIME_ENVIRONMENT_ASLEEP_MESSAGE
          )
    )
    return false
  }
}

/**
 * The open budget for a link a request opens. A paired desktop's person call may wake an idle WSL
 * host, which outlasts a phone's budget; that desktop waits for it (RELAYED_WSL_WAKE_BUDGET_MS).
 * A phone keeps its own deadline, and a poll never starts the host, so it keeps it too.
 */
export function relayLinkOpenBudgetMs(
  phone: Pick<RelayedPhone, 'delegatedScope'>,
  background: boolean
): number {
  return phone.delegatedScope === 'runtime' && !background
    ? RELAYED_WSL_WAKE_BUDGET_MS
    : PHONE_RELAY_OPEN_BUDGET_MS
}

export function relayedPhoneKey(phone: Pick<RelayedPhone, 'deviceId' | 'phoneKey'>): string {
  return phone.phoneKey ?? phone.deviceId
}

export function linkKey(connectionId: string, environmentId: string): string {
  return `${connectionId}\0${environmentId}`
}

export function unavailable(message: string): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError('remote_runtime_unavailable', message)
}

export function relayError(error: unknown, fallback: string): RemoteRuntimeClientError {
  return error instanceof RemoteRuntimeClientError ? error : unavailable(fallback)
}

/** Only a redeem link setup or queue refusal names the target the request never reached. */
export function failure(
  id: string,
  code: string,
  message: string,
  refusedTarget?: string,
  details?: unknown
): string {
  const data = refusedTarget?.isWellFormed()
    ? RELAY_REQUEST_NOT_FORWARDED + toRuntimeExecutionHostId(refusedTarget)
    : details
  const error = { code, message, ...(data === undefined ? {} : { data }) }
  return JSON.stringify({ id, ok: false, error, _meta: { runtimeId: null } })
}

/** A refusal of a request the relay never sent to its host. */
export function notForwardedFailure(
  id: string,
  error: RemoteRuntimeClientError,
  method: string | undefined,
  environmentId: string
): string {
  return failure(
    id,
    relayRefusalCode(error, method),
    error.message,
    method === 'bots.access.redeem' ? environmentId : undefined,
    method === 'folderWorkspace.create' ? { requestSent: false } : undefined
  )
}

/** One deadline for everything a link does after its server is prepared (grant sync, then the
 *  socket), so a phone's request is answered within its own deadline. */
function relaySetupDeadline(budgetMs: number): {
  within: <T>(step: Promise<T>) => Promise<T>
  remaining: () => number
} {
  const deadline = Date.now() + budgetMs
  const remaining = (): number => Math.max(0, deadline - Date.now())
  return {
    remaining,
    within: async (step) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          step,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () => reject(unavailable('The server did not answer in time.')),
              remaining()
            )
          })
        ])
      } finally {
        clearTimeout(timer)
      }
    }
  }
}
