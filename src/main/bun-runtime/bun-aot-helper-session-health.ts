import type { ChildProcess } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import type { BunAotRolloutEnrollment } from '#shared/runtime/bun-aot-rollout-policy'
import { resolveOrcaInternalChildName } from '#shared/runtime/orcad-internal-child'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import {
  BUN_AOT_HELPER_EXIT_SIGNALS,
  BUN_AOT_NODE_SAMPLE_RATE,
  type BUN_AOT_HELPER_UPTIME_BUCKETS
} from '#shared/telemetry/schemas/telemetry-bun-aot-event-schemas'
import { onHostMemorySample } from '../memory/host-memory-sample-tick'
import { isHostQuitPending, isHostShuttingDown } from '../host/host-shutdown-state'
import { readHelperMemory } from './bun-aot-helper-memory'

export type BunAotRuntimeHealthPayload = EventProps<'bun_aot_runtime_health'>

export type BunAotRuntimeHealthSink = {
  isEnabled: () => boolean
  track: (payload: BunAotRuntimeHealthPayload) => boolean
}

export type BunAotHelper = {
  runtime_mode: BunAotRuntimeHealthPayload['runtime_mode']
  child_role: BunAotRuntimeHealthPayload['child_role']
  daemon_kind?: BunAotRuntimeHealthPayload['daemon_kind']
  daemon_build?: BunAotRuntimeHealthPayload['daemon_build']
  xterm_fast_path?: BunAotRuntimeHealthPayload['xterm_fast_path']
  enrollment?: BunAotRolloutEnrollment
}

/** `jit_daemon` has its own switch and failures; the name is historical, nothing in it has a JIT. */
export type BunAotHealthRole = 'daemon' | 'jit_daemon' | 'backend' | 'scanner' | 'sidecar'

export function telemetryRole(
  role: BunAotHealthRole,
  isAboutBun: boolean
): Pick<BunAotHelper, 'child_role' | 'daemon_build'> {
  if (role === 'jit_daemon') {
    return { child_role: 'daemon', daemon_build: process.platform === 'darwin' ? 'jit' : 'aot' }
  }
  return role === 'daemon' && isAboutBun
    ? { child_role: role, daemon_build: 'aot' }
    : { child_role: role }
}

export const bunAotDaemonKind = (entryPath: string): 'terminal' | 'provider_relay' =>
  resolveOrcaInternalChildName(entryPath) === 'daemon-relay-entry' ? 'provider_relay' : 'terminal'

export type HelperExit = { code: number | null; signal: string | null }

type DaemonJob = BunAotRuntimeHealthPayload['daemon_job']

type RunningHelper = {
  helper: BunAotHelper
  pid: number
  startedAtMs: number
  isAlive: () => boolean
}

const MEMORY_AFTER_MS = 30 * 60_000
// Skips the start-up peak of a helper that was only just restarted.
const MEMORY_MIN_UPTIME_MS = 60_000
const MAX_EXIT_EVENTS_PER_HELPER = 3

let sink: BunAotRuntimeHealthSink | null = null
// Keep the session deadline across restarts without retaining a retired child.
const memoryDueAt = new Map<string, number>()
const awaitingMemory = new Map<string, RunningHelper>()
const memorySettled = new Set<string>()
const exitCounts = new Map<string, number>()
const busyReplySettled = new Set<string>()
let stopMemoryTick: (() => void) | null = null

export function setHelperSessionHealthSink(next: BunAotRuntimeHealthSink | null): void {
  sink = next
}

export const bunAotHelperKey = (helper: BunAotHelper): string =>
  `${helper.child_role}:${helper.daemon_kind ?? ''}:${helper.daemon_build ?? ''}:${helper.runtime_mode}`

function uptimeBucket(startedAtMs: number): (typeof BUN_AOT_HELPER_UPTIME_BUCKETS)[number] {
  const minutes = (Date.now() - startedAtMs) / 60_000
  return minutes < 1
    ? '<1m'
    : minutes < 10
      ? '1-10m'
      : minutes < 60
        ? '10-60m'
        : minutes < 8 * 60
          ? '1-8h'
          : minutes < 24 * 60
            ? '8-24h'
            : minutes < 7 * 24 * 60
              ? '1-7d'
              : '7d+'
}

/** Null when this row is sampled out. */
function sampling(helper: BunAotHelper): { sample_rate?: typeof BUN_AOT_NODE_SAMPLE_RATE } | null {
  if (helper.runtime_mode === 'bun_aot') {
    return {}
  }
  return Math.random() < BUN_AOT_NODE_SAMPLE_RATE ? { sample_rate: BUN_AOT_NODE_SAMPLE_RATE } : null
}

/** One memory reading per helper and session, on the first tick after 30 minutes that finds it running. */
export function watchHelperMemory(running: RunningHelper): void {
  const key = bunAotHelperKey(running.helper)
  if (process.platform === 'win32' || memorySettled.has(key)) {
    return
  }
  if (!memoryDueAt.has(key)) {
    memoryDueAt.set(key, performance.now() + MEMORY_AFTER_MS)
  }
  awaitingMemory.set(key, running)
  stopMemoryTick ??= onHostMemorySample(sampleDueHelperMemory)
}

function sampleDueHelperMemory(): void {
  const now = performance.now()
  for (const [key, running] of awaitingMemory) {
    const dueAt = memoryDueAt.get(key)
    const { helper, pid, startedAtMs, isAlive } = running
    if (
      dueAt === undefined ||
      now < dueAt ||
      Date.now() - startedAtMs < MEMORY_MIN_UPTIME_MS ||
      !isAlive() ||
      !sink?.isEnabled()
    ) {
      continue
    }
    awaitingMemory.delete(key)
    memorySettled.add(key)
    const sampled = sampling(helper)
    if (!sampled) {
      continue
    }
    void readHelperMemory(pid)
      .then((memory) => {
        if (memory && isAlive()) {
          sink?.track({
            ...helper,
            ...memory,
            ...sampled,
            phase: 'memory',
            uptime_bucket: uptimeBucket(startedAtMs)
          })
        }
      })
      .catch(() => {})
  }
  stopMemoryTickIfIdle()
}

function stopMemoryTickIfIdle(): void {
  if (awaitingMemory.size === 0) {
    stopMemoryTick?.()
    stopMemoryTick = null
  }
}

/** For a helper that ended by itself, or was killed for not answering, after a good start. */
export function trackHelperExit(
  helper: BunAotHelper,
  startedAtMs: number,
  exit: HelperExit | null,
  daemonJob?: DaemonJob
): void {
  const key = bunAotHelperKey(helper)
  const seen = exitCounts.get(key) ?? 0
  if (
    seen >= MAX_EXIT_EVENTS_PER_HELPER ||
    isHostShuttingDown() ||
    isHostQuitPending() ||
    !sink?.isEnabled()
  ) {
    return
  }
  const accepted = sink.track({
    ...helper,
    phase: 'exited',
    uptime_bucket: uptimeBucket(startedAtMs),
    ...exitFields(exit),
    ...(daemonJob ? { daemon_job: daemonJob } : {})
  })
  if (accepted) {
    exitCounts.set(key, seen + 1)
  }
}

function exitFields(
  exit: Partial<HelperExit> | null
): Pick<BunAotRuntimeHealthPayload, 'exit_code' | 'exit_signal'> {
  const signal = exit?.signal
  return {
    ...(typeof exit?.code === 'number' ? { exit_code: exit.code } : {}),
    ...(signal
      ? { exit_signal: BUN_AOT_HELPER_EXIT_SIGNALS.find((known) => known === signal) ?? 'other' }
      : {})
  }
}

/** For a terminal daemon that ended while no app was connected to it. */
export function trackHelperEndFoundAtStart(
  helper: BunAotHelper,
  { job, ...exit }: Partial<HelperExit> & { job?: DaemonJob },
  appVersionMatch: BunAotRuntimeHealthPayload['daemon_app_version_match']
): void {
  if (sink?.isEnabled()) {
    sink.track({
      ...helper,
      phase: 'found_ended',
      ...(job ? { daemon_job: job } : {}),
      ...exitFields(exit),
      daemon_app_version_match: appVersionMatch
    })
  }
}

export function trackAdoptedDaemon(
  helper: BunAotHelper,
  startedAtMs: number,
  appVersionMatch: BunAotRuntimeHealthPayload['daemon_app_version_match']
): void {
  const sampled = sink?.isEnabled() ? sampling(helper) : null
  if (sampled) {
    sink?.track({
      ...helper,
      ...sampled,
      phase: 'adopted',
      uptime_bucket: uptimeBucket(startedAtMs),
      daemon_app_version_match: appVersionMatch
    })
  }
}

/** Median and slowest answer of one daemon during heavy output, once per runtime and session. */
export function trackDaemonBusyReply(helper: BunAotHelper, medianMs: number, maxMs: number): void {
  const key = bunAotHelperKey(helper)
  if (busyReplySettled.has(key) || !sink?.isEnabled()) {
    return
  }
  busyReplySettled.add(key)
  const sampled = sampling(helper)
  if (sampled) {
    sink.track({
      ...helper,
      ...sampled,
      phase: 'busy',
      busy_reply_ms: Math.round(medianMs),
      busy_reply_max_ms: Math.round(maxMs)
    })
  }
}

const probes = new WeakMap<object, BunAotHelperHealthProbe>()

export type BunAotHelperHealthProbe = {
  helper: BunAotHelper
  /** `isAlive` must stay true only while `pid` is this helper; without it memory is not read later. */
  markReady: (pid?: number, isAlive?: () => boolean) => void
  /** Ignored before `markReady`, where start failures are reported instead. */
  markExited: (exit: HelperExit) => void
}

export function registerBunAotHelperProbe(child: object, probe: BunAotHelperHealthProbe): void {
  probes.set(child, probe)
}

export function unwatchBunAotHelperMemory(child: ChildProcess): void {
  const probe = probes.get(child)
  if (!probe) {
    return
  }
  const key = bunAotHelperKey(probe.helper)
  if (awaitingMemory.get(key)?.helper === probe.helper) {
    awaitingMemory.delete(key)
    stopMemoryTickIfIdle()
  }
}

export function markBunAotHelperExited(child: ChildProcess): void {
  probes.get(child)?.markExited({ code: child.exitCode, signal: child.signalCode })
}

export function resetHelperSessionHealthForTests(): void {
  sink = null
  memoryDueAt.clear()
  awaitingMemory.clear()
  memorySettled.clear()
  exitCounts.clear()
  busyReplySettled.clear()
  stopMemoryTick?.()
  stopMemoryTick = null
}
