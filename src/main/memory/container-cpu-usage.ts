import type { ContainerCpuLimitBasis } from '#shared/diagnostics/process-stats-types'
import { computeContainerCpuUsagePercent, coresToNumber } from './container-cpu-paths'
export {
  computeContainerCpuUsagePercent,
  containerRuntimeBoundary,
  guestRelativePath,
  mountRelativePath,
  parseCgroupV1Paths,
  parseCgroupMounts,
  parseCgroupV2Path,
  parseCpusetCpuCount,
  parseCpuMax,
  parseCpuStatUsageNanos
} from './container-cpu-paths'
import {
  detectContainer,
  readV1Sample,
  readV2Sample,
  resolveDeps,
  sameScope
} from './container-cpu-files'
import type {
  ContainerCpuDeps,
  ContainerCpuProbe,
  Reading,
  ResolvedDeps,
  Scope
} from './container-cpu-files'
export type { ContainerCpuDeps, ContainerCpuProbe, Scope } from './container-cpu-files'

/**
 * Container CPU usage as a share of the guest's effective CPU allocation.
 *
 * Membership: Linux containers only, proven by container markers (`/proc/1/environ` `container=`
 * or systemd's `/run/systemd/container` copy of it, `/.dockerenv`, `/run/.containerenv`) or a
 * positively identified runtime cgroup boundary (`docker`/`libpod`/`lxc`/`kubepods`/…). A bare
 * systemd host (`0::/init.scope`, no markers) and a WSL2 distro (`container=wsl`) return
 * `undefined` so the container fields are omitted.
 * Scope: the guest root — the cgroup namespace/mount root of the container, never this process's
 * internal service slice (`/proc/self/cgroup`) and never an `init.scope` leaf.
 * Window: begin before and finish after the caller's shared 100ms window. Each half timestamps
 * its usage counter read with the midpoint of a before/after bracket, so probe latency cannot
 * inflate the denominator; a counter read slower than 10ms cannot be placed in time and yields
 * `null`.
 * Denominator provenance is reported in `containerCpuLimitBasis` as the binding constraint: a
 * quota no larger than the cpuset (`cgroup-v{1,2}-quota`) or the visible cpuset alone
 * (`cgroup-v{1,2}-cpuset`). Under LXCFS a guest may show `cpu.max = max 100000` while a host-side
 * parent quota is hidden above the namespace; such a guest reports the cpuset basis, never a
 * verified quota. Any unreadable file (EACCES), malformed value, counter reset, or a
 * scope/mount/quota/cpuset that differs between begin and finish yields `null` with basis
 * `unavailable`, never 0. Only those two endpoints are compared: a limit that changes and
 * reverts inside the window is not detected.
 * `0` is returned only for a proven-idle window (`deltaUsage === 0n`); tiny positive usage stays
 * positive (and prints as `<0.1%` in the CLI).
 */
export type ContainerCpuSample = {
  containerCpuUsagePercent: number | null
  containerCpuLimitCores: number | null
  containerCpuLimitBasis: ContainerCpuLimitBasis
}

function unavailableSample(): ContainerCpuSample {
  return {
    containerCpuUsagePercent: null,
    containerCpuLimitCores: null,
    containerCpuLimitBasis: 'unavailable'
  }
}

async function readSampleFor(
  deps: ResolvedDeps,
  scope: Scope
): Promise<{ reading: Reading | null; usageAtNs: bigint }> {
  if (scope.kind === 'v2') {
    return readV2Sample(deps, scope)
  }
  if (scope.kind === 'v1') {
    return readV1Sample(deps, scope)
  }
  return { reading: null, usageAtNs: deps.nowNs() }
}

/**
 * First half of a container CPU sample: proves membership and reads counters and limit.
 * Returns `undefined` outside a Linux container so container fields are omitted entirely.
 */
export async function beginContainerCpuSample(
  options: ContainerCpuDeps = {}
): Promise<ContainerCpuProbe | undefined> {
  const deps = resolveDeps(options)
  if (deps.signal?.aborted) {
    return undefined
  }
  try {
    const scope = await detectContainer(deps)
    if (!scope || deps.signal?.aborted) {
      return undefined
    }
    const { reading, usageAtNs } = await readSampleFor(deps, scope)
    if (deps.signal?.aborted) {
      return undefined
    }
    return { scope, before: reading, startedAtNs: usageAtNs }
  } catch {
    return { scope: { kind: 'unknown' }, before: null, startedAtNs: 0n }
  }
}

/**
 * Second half: re-read scope, counters and limit after the window. A scope or limit that differs
 * from the begin reading → fail-closed null (endpoint equality, not continuous monitoring).
 */
export async function finishContainerCpuSample(
  probe: ContainerCpuProbe,
  options: ContainerCpuDeps = {}
): Promise<ContainerCpuSample> {
  const deps = resolveDeps(options)
  if (!probe.before || deps.signal?.aborted) {
    return unavailableSample()
  }
  try {
    const scopeAfter = await detectContainer(deps)
    if (!scopeAfter || !sameScope(probe.scope, scopeAfter)) {
      return unavailableSample()
    }
    const { reading: after, usageAtNs: endedAtNs } = await readSampleFor(deps, scopeAfter)
    if (!after || after.signature !== probe.before.signature) {
      return unavailableSample()
    }
    const percent = computeContainerCpuUsagePercent(
      after.usageNanos - probe.before.usageNanos,
      endedAtNs - probe.startedAtNs,
      after.allocation
    )
    return percent === null
      ? unavailableSample()
      : {
          containerCpuUsagePercent: percent,
          containerCpuLimitCores: coresToNumber(after.allocation),
          containerCpuLimitBasis: after.basis
        }
  } catch {
    return unavailableSample()
  }
}
