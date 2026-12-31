// What each host keeps of its threads, read when the host says it changed, and this window's own news for it.
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { THREAD_SYNC_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/mobile-runtime-capabilities'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { threadKey } from '#shared/threads/thread-record'
import { onThreadsChanged } from '@/lib/threads-changed-window-event'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import {
  getRuntimeTargetHostId,
  ipcOrRuntimeTargetForHostId
} from '@/runtime/rpc/targets/runtime-client-target'
import type { HostThreads, ThreadReport } from './reconcile-host-thread'

const MAX_REPORTS = 300
const SETTLE_MS = 100
const VAGUE_MS = 5000
/** Then the next change, or the host's return, asks again. */
const MAX_RETRIES = 6

type FollowedHost = {
  target: RuntimeClientTarget
  revision?: string
  /** Not sent yet, by thread. */
  reports: Map<string, { report: ThreadReport; row: string }>
  /** What the host was last told of each row, and its answer: until that changes, telling it again does nothing. */
  told: Map<string, { report: string; revision: string }>
  running: boolean
  again: boolean
  retries: number
  /** How far this clock is ahead, by an answer that took so long: the slower, the vaguer. */
  clock?: { behind: number; tookMs: number }
  timer?: ReturnType<typeof setTimeout>
  dueAt?: number
  stops: (() => void)[]
}

const hosts = new Map<ExecutionHostId, FollowedHost>()
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<ExecutionHostId, HostThreads> = new Map()

function publish(next: ReadonlyMap<ExecutionHostId, HostThreads>): void {
  snapshot = next
  listeners.forEach((listener) => listener())
}

export const readHostThreads = (): ReadonlyMap<ExecutionHostId, HostThreads> => snapshot

export function subscribeHostThreads(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The host that keeps the threads of a workspace on `host`: this app keeps those it runs over SSH. */
export function threadKeeper(host: ExecutionHostId): ExecutionHostId | undefined {
  const target = isSharedBotHost(host) ? null : ipcOrRuntimeTargetForHostId(host)
  return target ? getRuntimeTargetHostId(target) : undefined
}

export function followHostThreads(keeper: ExecutionHostId): void {
  const target = hosts.has(keeper) ? null : ipcOrRuntimeTargetForHostId(keeper)
  if (!target) {
    return
  }
  const host: FollowedHost = {
    target,
    reports: new Map(),
    told: new Map(),
    running: false,
    again: false,
    retries: 0,
    stops: []
  }
  hosts.set(keeper, host)
  const read = () => {
    host.retries = 0
    schedule(keeper, host, SETTLE_MS)
  }
  host.stops.push(onThreadsChanged(read, keeper))
  if (target.kind === 'environment') {
    host.stops.push(subscribeRuntimeHostContactRegained(target.environmentId, read))
  }
  read()
}

/** No report takes back one that was not sent yet. A server reached two ways can have two rows for one thread. */
export function reportThread(
  keeper: ExecutionHostId,
  key: string,
  row: string,
  report: ThreadReport | undefined
): void {
  const host = hosts.get(keeper)
  const next = report && JSON.stringify(report)
  const told = host?.told.get(row)
  const queued = host?.reports.get(key)
  if (!report || (told?.report === next && told?.revision === host?.revision)) {
    if (queued?.row === row) {
      host?.reports.delete(key)
    }
    return
  }
  const isOlderRow =
    queued && queued.row !== row && (queued.report.choice?.at ?? 0) >= (report.choice?.at ?? 0)
  if (!isOlderRow && host && JSON.stringify(queued?.report) !== next) {
    host.reports.set(key, { report, row })
    schedule(keeper, host, SETTLE_MS)
  }
}

/** Asks a host again after this window told it something in another way. */
export function rereadHostThreads(keeper: ExecutionHostId | undefined): void {
  const host = keeper && hosts.get(keeper)
  if (host) {
    schedule(keeper, host, SETTLE_MS)
  }
}

export function stopHostThreads(): void {
  for (const host of hosts.values()) {
    clearTimeout(host.timer)
    host.stops.forEach((stop) => stop())
  }
  hosts.clear()
  publish(new Map())
}

function schedule(keeper: ExecutionHostId, host: FollowedHost, delayMs: number): void {
  if (host.running) {
    host.again = true
    return
  }
  const dueAt = Date.now() + delayMs
  if (host.dueAt !== undefined && host.dueAt <= dueAt) {
    return
  }
  clearTimeout(host.timer)
  host.dueAt = dueAt
  host.timer = setTimeout(() => void run(keeper, host), delayMs)
}

async function run(keeper: ExecutionHostId, host: FollowedHost): Promise<void> {
  host.running = true
  host.dueAt = undefined
  host.again = false
  const done = await sync(keeper, host).catch(() => false)
  host.running = false
  if (hosts.get(keeper) !== host) {
    return
  }
  if (done) {
    host.retries = 0
    if (host.again || host.reports.size > 0) {
      schedule(keeper, host, SETTLE_MS)
    }
    return
  }
  if (host.again) {
    // Something new came up during the last try.
    host.retries = 0
  }
  if (host.retries < MAX_RETRIES) {
    schedule(keeper, host, 1000 * 2 ** host.retries)
    host.retries += 1
  }
}

/** False when the host could not be asked, to try again. */
async function sync(keeper: ExecutionHostId, host: FollowedHost): Promise<boolean> {
  const support = await structuredAgentSessionHostCapabilityState(
    host.target,
    THREAD_SYNC_RUNTIME_CAPABILITY,
    true
  )
  if (support !== 'supported') {
    if (support === 'unsupported') {
      host.reports.clear()
      return true
    }
    return false
  }
  const pairing = captureRuntimeTargetPairing(host.target)
  const sent = [...host.reports].slice(0, MAX_REPORTS)
  const askedAt = Date.now()
  const result = await callRuntimeRpc(
    pairing.target,
    'threads.sync',
    {
      revision: host.revision,
      ...(sent.length ? { report: sent.map(([, { report }]) => report) } : {})
    },
    { background: true, wake: false }
  )
  if (hosts.get(keeper) !== host || !pairing.isCurrent()) {
    return true
  }
  for (const [key, queued] of sent) {
    host.told.set(queued.row, { report: JSON.stringify(queued.report), revision: result.revision })
    if (host.reports.get(key) === queued) {
      host.reports.delete(key)
    }
  }
  host.revision = result.revision
  const behind = clockAhead(host, askedAt, result.now)
  if ('threads' in result) {
    const threads = new Map(result.threads.map((thread) => [threadKey(thread), thread]))
    publish(new Map(snapshot).set(keeper, { behind, askedAt, floor: result.floor, threads }))
  } else {
    const known = snapshot.get(keeper)
    if (known) {
      publish(new Map(snapshot).set(keeper, { ...known, behind, askedAt }))
    }
  }
  return true
}

/** The same as long as it can be right: a choice sent out must come back with its own time. */
function clockAhead(host: FollowedHost, askedAt: number, hostNow: number): number {
  const tookMs = Date.now() - askedAt
  const behind = Math.round(askedAt + tookMs / 2) - hostNow
  const { clock } = host
  if (
    !clock ||
    (clock.tookMs > VAGUE_MS && tookMs < clock.tookMs) ||
    Math.abs(behind - clock.behind) > (tookMs + clock.tookMs) / 2 + 1
  ) {
    host.clock = { behind, tookMs }
    return behind
  }
  return clock.behind
}
