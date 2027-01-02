import path from 'node:path'
import {
  minCores,
  mountIdentity,
  mountRelativePath,
  parseCpusetCpuCount,
  parseCpuMax,
  parseCpuStatUsageNanos,
  parseDecimalNanos,
  type CpuCores
} from './container-cpu-paths'
import { readTextChecked } from './container-cpu-files'
import type { Limit, Reading, ResolvedDeps, V1Scope, V2Scope } from './container-cpu-files'

function ancestorDirs(dir: string, mountRoot: string): string[] | null {
  if (dir !== mountRoot && !dir.startsWith(`${mountRoot}/`)) {
    return null
  }
  const dirs: string[] = []
  let current = dir
  for (;;) {
    dirs.push(current)
    if (current === mountRoot) {
      return dirs
    }
    const parent = path.posix.dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

/**
 * Chooses the tighter of the quota chain and the cpuset once, quota winning ties, and reports
 * which one binds so the basis label matches the actual denominator.
 */
function pickAllocation(
  quotaCores: CpuCores | null,
  cpusetCount: number
): { allocation: CpuCores; quotaBinds: boolean } | null {
  const cpuset: CpuCores = { num: BigInt(cpusetCount), den: 1n }
  const quotaBinds =
    quotaCores !== null && quotaCores.num * cpuset.den <= cpuset.num * quotaCores.den
  const allocation = quotaBinds ? quotaCores : cpuset
  return allocation.num <= 0n ? null : { allocation, quotaBinds }
}

async function readV2Limit(
  deps: ResolvedDeps,
  dirs: readonly string[],
  cpusetText: string,
  cpusetCount: number,
  scope: V2Scope
): Promise<Limit | null> {
  let quotaCores: CpuCores | null = null
  let signature = `v2|${mountIdentity(scope.mount)}|${scope.guestRoot}|${cpusetText.trim()}`
  for (const [index, dir] of dirs.entries()) {
    const result = await readTextChecked(deps, `${dir}/cpu.max`)
    if (deps.signal?.aborted) {
      return null
    }
    if (result.kind === 'missing') {
      // Only the cgroup2 mount root may lack cpu.max; any deeper level must be readable.
      if (index === dirs.length - 1) {
        signature += `|${dir}:absent`
        continue
      }
      return null
    }
    if (result.kind !== 'ok') {
      return null
    }
    const parsed = parseCpuMax(result.text)
    if (!parsed) {
      return null
    }
    signature += `|${dir}:${result.text.trim()}`
    if (parsed.kind === 'quota') {
      quotaCores = quotaCores === null ? parsed.rational : minCores(quotaCores, parsed.rational)
    }
  }
  const binding = pickAllocation(quotaCores, cpusetCount)
  return binding === null
    ? null
    : {
        allocation: binding.allocation,
        basis: binding.quotaBinds ? 'cgroup-v2-quota' : 'cgroup-v2-cpuset',
        signature
      }
}

/** Reads the v2 guest limit chain for an already-read cpuset value. */
async function readV2LimitAt(
  deps: ResolvedDeps,
  scope: V2Scope,
  cpusetText: string,
  cpusetCount: number
): Promise<Limit | null> {
  const dirs = ancestorDirs(scope.guestRoot, scope.mount.mountPoint)
  return dirs ? readV2Limit(deps, dirs, cpusetText, cpusetCount, scope) : null
}

async function readV2Usage(deps: ResolvedDeps, guestRoot: string): Promise<bigint | null> {
  const stat = await readTextChecked(deps, `${guestRoot}/cpu.stat`)
  return stat.kind === 'ok' ? parseCpuStatUsageNanos(stat.text) : null
}

/**
 * Longest counter read whose instant is still trusted: 10% of the 100ms sample window. The kernel
 * samples the counter somewhere inside the read, so a slower read cannot be placed in time.
 */
const MAX_COUNTER_READ_NS = 10_000_000n

/**
 * Midpoint of the `nowNs()` bracket around a counter read, at most half the read away from the
 * true sampling instant; null when the read was too slow to trust (or the clock went backwards).
 */
function counterReadInstant(beforeNs: bigint, afterNs: bigint): bigint | null {
  const elapsedNs = afterNs - beforeNs
  return elapsedNs < 0n || elapsedNs > MAX_COUNTER_READ_NS ? null : beforeNs + elapsedNs / 2n
}

/** Reads v2 usage and the matching limit; `usageAtNs` is the midpoint of the usage read alone. */
export async function readV2Sample(
  deps: ResolvedDeps,
  scope: V2Scope
): Promise<{ reading: Reading | null; usageAtNs: bigint }> {
  const cpusetResult = await readTextChecked(deps, `${scope.guestRoot}/cpuset.cpus.effective`)
  const cpusetCount = cpusetResult.kind === 'ok' ? parseCpusetCpuCount(cpusetResult.text) : null
  const beforeNs = deps.nowNs()
  const usage = await readV2Usage(deps, scope.guestRoot)
  const usageAtNs = counterReadInstant(beforeNs, deps.nowNs())
  if (usageAtNs === null) {
    return { reading: null, usageAtNs: beforeNs }
  }
  if (
    deps.signal?.aborted ||
    cpusetResult.kind !== 'ok' ||
    cpusetCount === null ||
    usage === null
  ) {
    return { reading: null, usageAtNs }
  }
  const limit = await readV2LimitAt(deps, scope, cpusetResult.text, cpusetCount)
  return { reading: limit === null ? null : { ...limit, usageNanos: usage }, usageAtNs }
}

const V1_QUOTA = /^-1$|^[0-9]+$/
const V1_PERIOD = /^[0-9]+$/

async function readV1Limit(
  deps: ResolvedDeps,
  scope: V1Scope,
  cpusetDir: string
): Promise<Limit | null> {
  const effective = await readTextChecked(deps, `${cpusetDir}/cpuset.effective_cpus`)
  if (effective.kind === 'error') {
    return null
  }
  let source: { file: string; text: string } | null = null
  if (effective.kind === 'ok') {
    source = { file: 'cpuset.effective_cpus', text: effective.text }
  } else {
    const fallback = await readTextChecked(deps, `${cpusetDir}/cpuset.cpus`)
    if (fallback.kind === 'ok') {
      source = { file: 'cpuset.cpus', text: fallback.text }
    }
  }
  if (source === null) {
    return null
  }
  const cpusetCount = parseCpusetCpuCount(source.text)
  if (cpusetCount === null) {
    return null
  }
  const cpuDir = mountRelativePath(scope.mounts.cpu, scope.cpuPath)
  if (cpuDir === null) {
    return null
  }
  const dirs = ancestorDirs(cpuDir, scope.mounts.cpu.mountPoint)
  if (!dirs) {
    return null
  }
  let quotaCores: CpuCores | null = null
  let signature = `v1|${mountIdentity(scope.mounts.cpuacct)}|${mountIdentity(scope.mounts.cpu)}|${mountIdentity(scope.mounts.cpuset)}|${scope.cpuacctPath}|${scope.cpuPath}|${scope.cpusetPath}|${cpusetDir}/${source.file}:${source.text.trim()}`
  for (const dir of dirs) {
    const quota = await readTextChecked(deps, `${dir}/cpu.cfs_quota_us`)
    const period = await readTextChecked(deps, `${dir}/cpu.cfs_period_us`)
    if (deps.signal?.aborted || quota.kind === 'error' || period.kind === 'error') {
      return null
    }
    if (quota.kind === 'missing' && period.kind === 'missing') {
      signature += `|${dir}:absent`
      continue
    }
    if (quota.kind === 'missing' || period.kind === 'missing') {
      return null
    }
    // Plain decimal only, as in parseCpuMax: Number() would coerce `0x30d40`, `2e5` or `+200000`.
    const quotaText = quota.text.trim()
    const periodText = period.text.trim()
    if (!V1_QUOTA.test(quotaText) || !V1_PERIOD.test(periodText)) {
      return null
    }
    const periodValue = BigInt(periodText)
    if (periodValue <= 0n) {
      return null
    }
    signature += `|${dir}:${quotaText}/${periodText}`
    if (quotaText === '-1') {
      continue
    }
    const quotaValue = BigInt(quotaText)
    if (quotaValue <= 0n) {
      return null
    }
    const rational: CpuCores = { num: quotaValue, den: periodValue }
    quotaCores = quotaCores === null ? rational : minCores(quotaCores, rational)
  }
  const binding = pickAllocation(quotaCores, cpusetCount)
  return binding === null
    ? null
    : {
        allocation: binding.allocation,
        basis: binding.quotaBinds ? 'cgroup-v1-quota' : 'cgroup-v1-cpuset',
        signature
      }
}

/** Reads v1 usage and the matching limit; `usageAtNs` is the midpoint of the usage read alone. */
export async function readV1Sample(
  deps: ResolvedDeps,
  scope: V1Scope
): Promise<{ reading: Reading | null; usageAtNs: bigint }> {
  const cpuacctDir = mountRelativePath(scope.mounts.cpuacct, scope.cpuacctPath)
  const cpusetDir = mountRelativePath(scope.mounts.cpuset, scope.cpusetPath)
  if (cpuacctDir === null || cpusetDir === null) {
    return { reading: null, usageAtNs: deps.nowNs() }
  }
  const beforeNs = deps.nowNs()
  const usage = await readTextChecked(deps, `${cpuacctDir}/cpuacct.usage`)
  const usageAtNs = counterReadInstant(beforeNs, deps.nowNs())
  if (usageAtNs === null) {
    return { reading: null, usageAtNs: beforeNs }
  }
  const usageNanos = usage.kind === 'ok' ? parseDecimalNanos(usage.text) : null
  if (deps.signal?.aborted || usageNanos === null) {
    return { reading: null, usageAtNs }
  }
  const limit = await readV1Limit(deps, scope, cpusetDir)
  return { reading: limit === null ? null : { ...limit, usageNanos }, usageAtNs }
}
