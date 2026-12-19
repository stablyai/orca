import type { RelayedClientAudience } from '../../../shared/remote-runtime/relay/relayed-client-audience'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY } from '../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RepoShowOutcome } from './relay-antigravity-repo-override'
import type { RelayedPhoneReplies } from './relayed-phone-replies'

/** Total budget for relayed Antigravity preflight probes, leaving ample headroom inside mobile's 30s RPC deadline. */
export const RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS = 12_000

export const PREFLIGHT_CANCELED_MSG = 'The relayed request was cancelled.'
export const PREFLIGHT_TIMEOUT_MSG = 'Timed out confirming the executing Quibo server.'
export const PREFLIGHT_CONFIRM_FAILED_MSG =
  'Unable to confirm the executing Quibo server. Try again.'

export type HostAntigravitySupport = {
  supported: boolean
  runtimeId: string | null
}

/** Per-connection cache of whether the connected host advertises git.antigravity-headless-generation.v1. */
export type RelayAntigravityCapabilityCache = {
  antigravityHeadlessSupported?: boolean
  hostRuntimeId?: string | null
  inFlight?: Promise<HostAntigravitySupport | null>
  repoShowInFlight?: Map<string, Promise<RepoShowOutcome>>
}

export type RelayAntigravityProbeArgs = {
  socket: RemoteRuntimePassthroughSocket
  replies: RelayedPhoneReplies
  isCurrent: () => boolean
  timeoutMs: number
  hosts?: Pick<MobileDesktopRelayHosts, 'call'>
  host?: MobileDesktopRelayHost
  /** Who a refusal of a host call is worded for (the link's client). */
  audience?: RelayedClientAudience
  capabilityCache?: RelayAntigravityCapabilityCache
  signal?: AbortSignal
  connectionSignal?: AbortSignal
}

const statusReplySchema = lazyZodSchema(() =>
  z.looseObject({
    ok: z.literal(true),
    result: z.looseObject({
      capabilities: z.array(z.string()).optional(),
      runtimeId: z.string().optional()
    }),
    _meta: z.looseObject({ runtimeId: z.string().nullable().optional() }).optional()
  })
)

export function requirePreflightBudget(
  signal: AbortSignal | undefined,
  remainingMs: () => number
): number {
  if (signal?.aborted) {
    throw new Error(PREFLIGHT_CANCELED_MSG)
  }
  const timeoutMs = remainingMs()
  if (timeoutMs <= 0) {
    throw new Error(PREFLIGHT_TIMEOUT_MSG)
  }
  return timeoutMs
}

export function waitForWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new Error(PREFLIGHT_CANCELED_MSG))
  }
  if (timeoutMs <= 0) {
    return Promise.reject(new Error(PREFLIGHT_TIMEOUT_MSG))
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (outcome: () => void): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      outcome()
    }
    const onAbort = (): void => finish(() => reject(new Error(PREFLIGHT_CANCELED_MSG)))
    const timer = setTimeout(
      () => finish(() => reject(new Error(PREFLIGHT_TIMEOUT_MSG))),
      timeoutMs
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error))
    )
  })
}

export function sendRelayProbe(
  args: RelayAntigravityProbeArgs,
  prefix: string,
  method: string,
  params: Record<string, unknown> | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<unknown> {
  const id = `${prefix}:${randomUUID()}`
  const frame = JSON.stringify(params === undefined ? { id, method } : { id, method, params })
  return args.replies.request(id, () => args.socket.send(frame), timeoutMs, signal)
}

async function probeStatus(
  args: RelayAntigravityProbeArgs,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<HostAntigravitySupport | null> {
  const reply = await sendRelayProbe(
    args,
    'relay-antigravity-generation',
    'status.get',
    undefined,
    timeoutMs,
    signal
  )
  if (!args.isCurrent()) {
    return null
  }
  const status = statusReplySchema.safeParse(reply)
  if (!status.success) {
    throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
  }
  const resultRuntimeId = status.data.result.runtimeId || null
  const metaRuntimeId = status.data._meta?.runtimeId || null
  if (resultRuntimeId && metaRuntimeId && resultRuntimeId !== metaRuntimeId) {
    throw new Error(PREFLIGHT_CONFIRM_FAILED_MSG)
  }
  return {
    supported:
      status.data.result.capabilities?.includes(
        ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY
      ) === true,
    runtimeId: resultRuntimeId ?? metaRuntimeId
  }
}

export async function hostSupportsAntigravityGeneration(
  args: RelayAntigravityProbeArgs,
  remainingMs: () => number
): Promise<HostAntigravitySupport | null> {
  const cache = args.capabilityCache
  if (cache?.antigravityHeadlessSupported !== undefined) {
    return {
      supported: cache.antigravityHeadlessSupported,
      runtimeId: cache.hostRuntimeId ?? null
    }
  }
  if (!cache) {
    return probeStatus(args, remainingMs(), args.signal)
  }
  if (!cache.inFlight) {
    requirePreflightBudget(args.signal, remainingMs)
    const timeoutMs = Math.min(args.timeoutMs, RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS)
    const probe = probeStatus(args, timeoutMs, args.connectionSignal)
      .then((result) => {
        if (result !== null && args.isCurrent()) {
          cache.antigravityHeadlessSupported = result.supported
          cache.hostRuntimeId = result.runtimeId
        }
        return result
      })
      .finally(() => {
        if (cache.inFlight === probe) {
          cache.inFlight = undefined
        }
      })
    // Prevent unhandled rejection if the only caller aborts before the shared status probe settles.
    void probe.catch(() => undefined)
    cache.inFlight = probe
  }
  return waitForWithSignal(cache.inFlight, args.signal, remainingMs())
}
