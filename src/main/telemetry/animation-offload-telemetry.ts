import { powerMonitor } from 'electron'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { GPU_PROCESS_CRASH_REASONS } from '#shared/telemetry/schemas/telemetry-animation-offload-event-schemas'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { animationOffloadState } from '../startup/animation-offload/animation-offload-launch-state'
import { runAfterFirstWindowShown } from '../startup/main-window/first-window-deferral'
import { cpuPercentagesBetween, snapshotCpu, type CpuSnapshot } from './app-cpu-usage'
import { trackAndConfirm } from './client'
import { isHealthSampled } from './event-sampling'

type CpuUsageTrigger = 'half_hour' | 'toggled'

const WINDOW_FALLBACK_MS = 60_000
// Startup work would drown what animations cost.
const SETTLE_MS = 2 * 60_000
const WINDOW_MS = 30 * 60_000

function readCpu(): CpuSnapshot {
  const env = getAppEnvironment()
  return snapshotCpu(
    env.getAppMetrics(),
    env.getBrowserRendererPids?.() ?? new Set(),
    performance.now()
  )
}

/** A CPU row for the first half hour of a launch and for the time before a toggle, from sampled installs and everyone who uses or tries the setting. */
export function startAnimationOffloadTelemetry(
  store: Pick<NativeSettingsProjection, 'getSettings' | 'onSettingsChanged'>
): void {
  let start: CpuSnapshot | null = null
  let windowEnd: NodeJS.Timeout | undefined
  let reportedHalfHour = false

  /** Whether there was enough to report. */
  const report = (trigger: CpuUsageTrigger, optedIn: boolean): boolean | Promise<boolean> => {
    const state = animationOffloadState()
    const sampled = isHealthSampled(store.getSettings().telemetry?.installId)
    if (!start || state === 'unsupported' || (!sampled && !optedIn)) {
      return false
    }
    const usage = cpuPercentagesBetween(start, readCpu())
    return (
      usage !== null &&
      trackAndConfirm('app_cpu_usage', {
        animation_offload: state,
        trigger,
        sample_group: sampled ? 'health' : 'opt_in',
        window_minutes: usage.windowMinutes,
        main_cpu_pct: usage.main,
        renderer_cpu_pct: usage.renderer,
        gpu_cpu_pct: usage.gpu
      })
    )
  }

  // Windows keep following each other, so that the row before a toggle is about recent work and as long as others.
  const beginWindow = (): void => {
    clearTimeout(windowEnd)
    start = readCpu()
    windowEnd = setTimeout(() => {
      if (!reportedHalfHour) {
        reportedHalfHour = true
        report('half_hour', store.getSettings().experimentalAnimationOffload === true)
      }
      beginWindow()
    }, WINDOW_MS)
    windowEnd.unref()
  }

  runAfterFirstWindowShown(() => {
    setTimeout(() => {
      beginWindow()
      // The clock may go on while the computer sleeps.
      powerMonitor.on('resume', beginWindow)
    }, SETTLE_MS).unref()
  }, WINDOW_FALLBACK_MS)
  store.onSettingsChanged((updates) => {
    if (!('experimentalAnimationOffload' in updates) || !start) {
      return
    }
    const sample = start
    const accepted = report('toggled', true)
    if (accepted === false) {
      return
    }
    start = null
    if (accepted !== true) {
      // A resume or new window supersedes this sample while the backend decides.
      const end = windowEnd
      void accepted.then((sent) => {
        if (!sent && end === windowEnd) {
          start = sample
        }
      })
    }
  })
}

let gpuCrashTracked = false

export function trackGpuProcessCrash(reason: string): void {
  const known = GPU_PROCESS_CRASH_REASONS.find((candidate) => candidate === reason)
  if (gpuCrashTracked || !known) {
    return
  }
  const accepted = trackAndConfirm('gpu_process_crashed', {
    animation_offload: animationOffloadState(),
    reason: known
  })
  gpuCrashTracked = accepted !== false
  if (typeof accepted !== 'boolean') {
    void accepted.then((sent) => {
      gpuCrashTracked = sent
    })
  }
}
