import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import { readSwapVolumeFreeSpace } from './swap-volume-free-space'
import { notePreGoneHostMemorySample } from './pre-gone-pty-tree-memory'
import { buildLinuxOomKillDetails } from './linux-oom-kill-attribution'
import { readLinuxOomKillCounters, type LinuxOomKillCounters } from './linux-oom-kill-reader'
import { sampleMainMemoryFootprint } from '../../memory/main-memory-spike-capture'
import { notifyHostMemorySample } from '../../memory/host-memory-sample-tick'
import {
  getSystemMemoryDetails,
  SYSTEM_MEMORY_KEY_PREFIX,
  withSwapVolumeFreeSpace
} from './system-memory-details'

// Sample frequently: post-exit reads can hide transient pressure after memory is released.

export const PRE_GONE_SYSTEM_MEMORY_SAMPLE_INTERVAL_MS = 10_000

type CrashReportDetails = Record<string, CrashReportDetailValue>

type PreGoneSystemMemorySample = {
  details: CrashReportDetails
  sampledAtMs: number
  /** Time of the tick that issued statfs, even if it resolved on a later tick. */
  swapVolumeSampledAtMs?: number
}

let preGoneSample: PreGoneSystemMemorySample | null = null
let preGoneTimer: ReturnType<typeof setInterval> | null = null
let swapVolumeReadInFlight = false
let oomKillReadInFlight = false
let samplingGeneration = 0
let sampleTick = 0

type OomKillBaseline = { counters: LinuxOomKillCounters; sampledAtMs: number }
// Keep two baselines so a tick landing between the kill and a delayed gone event cannot zero the delta.
let oomKillBaselines: OomKillBaseline[] = []
const PRESSURE_SIGNAL_KEY = `${SYSTEM_MEMORY_KEY_PREFIX}PressureSignal`

// Carry the last volume reading with its own age; delayed statfs must not erase it.
function withCarriedSwapVolume(sample: PreGoneSystemMemorySample): PreGoneSystemMemorySample {
  const previous = preGoneSample
  if (!previous || previous.swapVolumeSampledAtMs === undefined) {
    return sample
  }
  const freeMB = previous.details[`${SYSTEM_MEMORY_KEY_PREFIX}SwapVolumeFreeMB`]
  const volume = previous.details[`${SYSTEM_MEMORY_KEY_PREFIX}SwapVolume`]
  if (typeof freeMB !== 'number' || typeof volume !== 'string') {
    return sample
  }
  return {
    ...sample,
    details: withSwapVolumeFreeSpace(sample.details, { freeMB, volume }, process.platform, false),
    swapVolumeSampledAtMs: previous.swapVolumeSampledAtMs
  }
}

function commitHostMemorySample(nowMs: number): boolean {
  try {
    const details = getSystemMemoryDetails()
    // The unconditional signal label does not prove any memory field was read.
    if (!Object.keys(details).some((key) => key !== PRESSURE_SIGNAL_KEY)) {
      return false
    }
    preGoneSample = withCarriedSwapVolume({ details, sampledAtMs: nowMs })
    notePreGoneHostMemorySample(details, nowMs)
    return true
  } catch {
    // Preserve the last good sample on read failure.
    return false
  }
}

async function mergeSwapVolumeFreeSpace(issuedOnTick: number): Promise<void> {
  if (swapVolumeReadInFlight) {
    return
  }
  swapVolumeReadInFlight = true
  const generation = samplingGeneration
  const issuedFor = preGoneSample
  try {
    const volume = await readSwapVolumeFreeSpace()
    if (volume && preGoneSample && generation === samplingGeneration) {
      // Failed host reads retain sample identity, so only the issuing tick proves co-timing.
      const coTimed = issuedOnTick === sampleTick
      preGoneSample = {
        ...preGoneSample,
        details: withSwapVolumeFreeSpace(preGoneSample.details, volume, process.platform, coTimed),
        swapVolumeSampledAtMs: issuedFor?.sampledAtMs
      }
    }
  } catch {
    // Keep the committed memory reading if the supplemental volume read fails.
  } finally {
    swapVolumeReadInFlight = false
  }
}

async function sampleLinuxOomKillBaseline(nowMs: number): Promise<void> {
  if (oomKillReadInFlight) {
    return
  }
  oomKillReadInFlight = true
  const generation = samplingGeneration
  try {
    const counters = await readLinuxOomKillCounters()
    if (counters && generation === samplingGeneration) {
      oomKillBaselines = [...oomKillBaselines.slice(-1), { counters, sampledAtMs: nowMs }]
    }
  } catch {
    // OOM attribution is supplemental; preserve prior baselines on read failure.
  } finally {
    oomKillReadInFlight = false
  }
}

export async function samplePreGoneSystemMemory(nowMs: number = Date.now()): Promise<void> {
  // Commit host memory before async probes, which may stall under paging pressure.
  const tick = ++sampleTick
  void sampleMainMemoryFootprint()
  const hostCommitted = commitHostMemorySample(nowMs)
  if (hostCommitted) {
    notifyHostMemorySample()
  }
  await Promise.all([
    hostCommitted ? mergeSwapVolumeFreeSpace(tick) : Promise.resolve(),
    sampleLinuxOomKillBaseline(nowMs)
  ])
}

export function startPreGoneSystemMemorySampling(
  intervalMs: number = PRE_GONE_SYSTEM_MEMORY_SAMPLE_INTERVAL_MS
): void {
  if (preGoneTimer) {
    return
  }
  void samplePreGoneSystemMemory()
  preGoneTimer = setInterval(() => void samplePreGoneSystemMemory(), intervalMs)
  preGoneTimer.unref?.()
}

export function preGoneSystemMemoryDetails(nowMs: number): CrashReportDetails {
  if (!preGoneSample) {
    return {}
  }
  const details: CrashReportDetails = {
    [`${SYSTEM_MEMORY_KEY_PREFIX}PreGoneSampleAgeMs`]: Math.max(
      0,
      nowMs - preGoneSample.sampledAtMs
    )
  }
  // Asynchronous volume reads need their own age rather than the host sample's age.
  if (preGoneSample.swapVolumeSampledAtMs !== undefined) {
    details[`${SYSTEM_MEMORY_KEY_PREFIX}PreGoneSwapVolumeAgeMs`] = Math.max(
      0,
      nowMs - preGoneSample.swapVolumeSampledAtMs
    )
  }
  for (const [key, value] of Object.entries(preGoneSample.details)) {
    details[`${SYSTEM_MEMORY_KEY_PREFIX}PreGone${key.slice(SYSTEM_MEMORY_KEY_PREFIX.length)}`] =
      value
  }
  return details
}

/** Linux only: non-blocking OOM-kill attribution comparing the oldest retained baseline to incident time. */
export async function captureLinuxOomKillDetailsAtIncident(
  nowMs: number = Date.now()
): Promise<CrashReportDetails> {
  const baseline = oomKillBaselines[0]
  if (!baseline) {
    return {}
  }
  try {
    const current = await readLinuxOomKillCounters(baseline.counters.daemonCgroupPath)
    return current
      ? buildLinuxOomKillDetails(baseline.counters, nowMs - baseline.sampledAtMs, current)
      : {}
  } catch {
    return {}
  }
}

export function resetLinuxOomKillBaselinesForTest(): void {
  oomKillBaselines = []
  oomKillReadInFlight = false
  samplingGeneration += 1
}
