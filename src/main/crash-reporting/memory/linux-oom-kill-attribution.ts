import type { CrashReportDetailValue } from '../../../shared/crash-reporting/crash-reporting'
import type { LinuxOomKillCounters } from './linux-oom-kill-reader'

// Pure attribution logic comparing a pre-gone Linux OOM baseline against a post-death reading.

type CrashReportDetails = Record<string, CrashReportDetailValue>

export type LinuxOomKillVerdict =
  | 'orca-cgroup-oom-kill'
  | 'shared-cgroup-oom-kill'
  | 'daemon-cgroup-oom-kill'
  | 'oom-kill-outside-orca-cgroups'
  | 'host-oom-kill-unattributed'
  | 'no-kernel-oom-kill'

export type LinuxOomKillScope = 'memcg-limit' | 'global'

function counterDelta(before: number | undefined, after: number | undefined): number | undefined {
  return before === undefined || after === undefined ? undefined : Math.max(0, after - before)
}

function oomKillVerdict(params: {
  vmstatDelta: number | undefined
  cgroupDelta: number | undefined
  cgroupGroupDelta: number | undefined
  daemonCgroupDelta: number | undefined
  daemonCgroupGroupDelta: number | undefined
  daemonCovered: boolean
  cgroupExclusive: boolean
}): LinuxOomKillVerdict | undefined {
  if ((params.cgroupDelta ?? 0) > 0 || (params.cgroupGroupDelta ?? 0) > 0) {
    return params.cgroupExclusive ? 'orca-cgroup-oom-kill' : 'shared-cgroup-oom-kill'
  }
  if ((params.daemonCgroupDelta ?? 0) > 0 || (params.daemonCgroupGroupDelta ?? 0) > 0) {
    return 'daemon-cgroup-oom-kill'
  }
  // Never claim no-kernel-oom-kill when host /proc/vmstat could not be read.
  if (params.vmstatDelta === 0) {
    return 'no-kernel-oom-kill'
  }
  if (params.vmstatDelta === undefined) {
    return undefined
  }
  const orcaCgroupQuiet =
    params.cgroupDelta === 0 &&
    (params.cgroupGroupDelta === undefined || params.cgroupGroupDelta === 0)
  return orcaCgroupQuiet && params.daemonCovered
    ? 'oom-kill-outside-orca-cgroups'
    : 'host-oom-kill-unattributed'
}

function oomKillScope(
  baseline: LinuxOomKillCounters,
  current: LinuxOomKillCounters
): LinuxOomKillScope | undefined {
  const limits = current.memoryLimits ?? []
  let unknown = current.memoryLimitsIncomplete === true || baseline.memoryLimitsIncomplete === true
  for (const limit of limits) {
    const before = baseline.memoryLimits?.find((entry) => entry.dir === limit.dir)?.localOomEvents
    const delta = counterDelta(before, limit.localOomEvents)
    if ((delta ?? 0) > 0) {
      return 'memcg-limit'
    }
    unknown ||= delta === undefined
  }
  // If a previously limited ancestor is no longer listed (e.g. raised to `max`), avoid reporting global.
  const currentDirs = new Set(limits.map((entry) => entry.dir))
  if (baseline.memoryLimits?.some((entry) => !currentDirs.has(entry.dir))) {
    unknown = true
  }
  return unknown ? undefined : 'global'
}

export function buildLinuxOomKillDetails(
  baseline: LinuxOomKillCounters,
  baselineAgeMs: number,
  current: LinuxOomKillCounters
): CrashReportDetails {
  const vmstatDelta = counterDelta(baseline.vmstatOomKill, current.vmstatOomKill)
  // Compare main cgroup counters only when both readings observed the same cgroup directory.
  const sameMainCgroup =
    baseline.cgroupDir !== undefined && baseline.cgroupDir === current.cgroupDir
  const cgroupDelta = sameMainCgroup
    ? counterDelta(baseline.cgroupOomKill, current.cgroupOomKill)
    : undefined
  const cgroupGroupDelta = sameMainCgroup
    ? counterDelta(baseline.cgroupOomGroupKill, current.cgroupOomGroupKill)
    : undefined
  // Compare daemon scope counters only when both readings observed the same scope path.
  const sameDaemonScope =
    baseline.daemonCgroupPath !== undefined &&
    baseline.daemonCgroupPath === current.daemonCgroupPath
  const daemonCgroupDelta = sameDaemonScope
    ? counterDelta(baseline.daemonCgroupOomKill, current.daemonCgroupOomKill)
    : undefined
  const daemonCgroupGroupDelta = sameDaemonScope
    ? counterDelta(baseline.daemonCgroupOomGroupKill, current.daemonCgroupOomGroupKill)
    : undefined

  if (
    vmstatDelta === undefined &&
    cgroupDelta === undefined &&
    cgroupGroupDelta === undefined &&
    daemonCgroupDelta === undefined &&
    daemonCgroupGroupDelta === undefined
  ) {
    return {}
  }

  const details: CrashReportDetails = {
    linuxOomKillBaselineAgeMs: Math.max(0, baselineAgeMs)
  }
  if (vmstatDelta !== undefined) {
    details.linuxOomKillHostDelta = vmstatDelta
  }
  if (cgroupDelta !== undefined) {
    details.linuxOomKillCgroupDelta = cgroupDelta
  }
  if (cgroupGroupDelta !== undefined) {
    details.linuxOomKillCgroupGroupDelta = cgroupGroupDelta
  }
  if (current.cgroupLeafKind !== undefined) {
    details.linuxOomKillCgroupLeafKind = current.cgroupLeafKind
  }
  if (daemonCgroupDelta !== undefined) {
    details.linuxOomKillDaemonCgroupDelta = daemonCgroupDelta
  }
  if (daemonCgroupGroupDelta !== undefined) {
    details.linuxOomKillDaemonCgroupGroupDelta = daemonCgroupGroupDelta
  }
  if (current.daemonSharesCgroup !== undefined) {
    details.linuxOomKillDaemonSharesCgroup = current.daemonSharesCgroup
  }

  const daemonCovered =
    (daemonCgroupDelta === 0 &&
      (daemonCgroupGroupDelta === undefined || daemonCgroupGroupDelta === 0)) ||
    (sameMainCgroup &&
      baseline.daemonSharesCgroup === true &&
      current.daemonCgroupPath === undefined)
  const cgroupExclusive =
    current.cgroupLeafKind === 'orca' &&
    baseline.daemonSharesCgroup !== true &&
    current.daemonSharesCgroup !== true

  const verdict = oomKillVerdict({
    vmstatDelta,
    cgroupDelta,
    cgroupGroupDelta,
    daemonCgroupDelta,
    daemonCgroupGroupDelta,
    daemonCovered,
    cgroupExclusive
  })
  if (verdict) {
    details.linuxOomKillVerdict = verdict
  }
  const scope =
    verdict === 'orca-cgroup-oom-kill' || verdict === 'shared-cgroup-oom-kill'
      ? oomKillScope(baseline, current)
      : undefined
  if (scope) {
    details.linuxOomKillScope = scope
  }
  if (current.cgroupMemoryMaxMB !== undefined) {
    details.linuxCgroupMemoryMaxMB = current.cgroupMemoryMaxMB
  }
  if (current.chainReachesRoot !== undefined) {
    details.linuxCgroupChainReachesRoot = current.chainReachesRoot
  }
  // Use baseline PSI because post-death PSI decays once the killed process releases its pages.
  if (baseline.hostMemoryPressure?.someAvg10 !== undefined) {
    details.linuxMemoryPressurePreGoneSomeAvg10 = baseline.hostMemoryPressure.someAvg10
  }
  if (baseline.hostMemoryPressure?.fullAvg10 !== undefined) {
    details.linuxMemoryPressurePreGoneFullAvg10 = baseline.hostMemoryPressure.fullAvg10
  }
  if (baseline.cgroupMemoryPressure?.fullAvg10 !== undefined) {
    details.linuxMemoryPressurePreGoneCgroupFullAvg10 = baseline.cgroupMemoryPressure.fullAvg10
  }
  return details
}
