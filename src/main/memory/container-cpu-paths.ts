import path from 'node:path'

/** Unified cgroup v2 path from `/proc/<pid>/cgroup`'s `0::` line. */
export function parseCgroupV2Path(contents: string): string | null {
  const line = contents.split('\n').find((entry) => entry.startsWith('0::'))
  const relative = line?.slice('0::'.length).trim()
  return relative?.startsWith('/') ? relative : null
}

/** Cgroup v1 paths per controller from lines such as `7:cpu,cpuacct:/docker/abc`. */
export function parseCgroupV1Paths(contents: string): Map<string, string> {
  const paths = new Map<string, string>()
  for (const line of contents.split('\n')) {
    const first = line.indexOf(':')
    const second = line.indexOf(':', first + 1)
    if (first === -1 || second === -1) {
      continue
    }
    const relative = line.slice(second + 1).trim()
    if (relative.startsWith('/')) {
      for (const controller of line.slice(first + 1, second).split(',')) {
        if (controller) {
          paths.set(controller, relative)
        }
      }
    }
  }
  return paths
}

/** `0-1,4,6` → 4. Empty, reversed ranges or malformed tokens → null. */
export function parseCpusetCpuCount(contents: string): number | null {
  const trimmed = contents.trim()
  if (trimmed.length === 0) {
    return null
  }
  let count = 0
  for (const part of trimmed.split(',')) {
    const range = /^(\d+)(?:-(\d+))?$/.exec(part.trim())
    if (!range) {
      return null
    }
    const start = Number(range[1])
    const end = range[2] === undefined ? start : Number(range[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) {
      return null
    }
    count += end - start + 1
  }
  return count > 0 && Number.isSafeInteger(count) ? count : null
}

const DECIMAL_INTEGER = /^[0-9]+$/

/** Exact effective core allocation as a rational, so 0.1% boundary checks never round. */
export type CpuCores = { num: bigint; den: bigint }

export function coresToNumber(cores: CpuCores): number {
  return Number(cores.num) / Number(cores.den)
}

/** Smaller of two allocations, compared exactly (`a <= b` ⇔ `a.num * b.den <= b.num * a.den`). */
export function minCores(a: CpuCores, b: CpuCores): CpuCores {
  return a.num * b.den <= b.num * a.den ? a : b
}

function rationalFromNumber(value: number): CpuCores | null {
  if (!Number.isFinite(value) || value <= 0) {
    return null
  }
  const [mantissa, exponent] = value.toString().split('e')
  const [intPart, fracPart = ''] = mantissa.split('.')
  const digits = `${intPart}${fracPart}`
  if (!/^\d+$/.test(digits)) {
    return null
  }
  const scale = fracPart.length - (exponent === undefined ? 0 : Number(exponent))
  const numerator = BigInt(digits)
  if (numerator <= 0n) {
    return null
  }
  return scale >= 0
    ? { num: numerator, den: 10n ** BigInt(scale) }
    : { num: numerator * 10n ** BigInt(-scale), den: 1n }
}

/**
 * `max 100000` → unlimited; `50000 100000` → 0.5 cores as quota/period; malformed → null.
 * Only plain decimal integer tokens are accepted: kernel writes `%llu %llu`, so `0x10000`,
 * `1e5`, `+100000` and negatives are malformed rather than silently coerced by Number().
 */
export function parseCpuMax(
  contents: string
): { kind: 'unlimited' } | { kind: 'quota'; rational: CpuCores } | null {
  const tokens = contents.trim().split(/\s+/)
  if (tokens.length !== 2 || !DECIMAL_INTEGER.test(tokens[1])) {
    return null
  }
  const period = BigInt(tokens[1])
  if (period <= 0n) {
    return null
  }
  if (tokens[0] === 'max') {
    return { kind: 'unlimited' }
  }
  if (!DECIMAL_INTEGER.test(tokens[0])) {
    return null
  }
  const quota = BigInt(tokens[0])
  if (quota <= 0n) {
    return null
  }
  return { kind: 'quota', rational: { num: quota, den: period } }
}

/** cgroup v2 `cpu.stat` `usage_usec` line → nanoseconds. */
export function parseCpuStatUsageNanos(contents: string): bigint | null {
  for (const line of contents.split('\n')) {
    const match = /^usage_usec\s+(\d+)\s*$/.exec(line.trim())
    if (match) {
      return BigInt(match[1]) * 1000n
    }
  }
  return null
}

export function parseDecimalNanos(contents: string): bigint | null {
  const trimmed = contents.trim()
  return /^\d+$/.test(trimmed) ? BigInt(trimmed) : null
}

export type MountEntry = {
  mountPoint: string
  /** Cgroup directory at the mount's root, relative to the mount namespace it was created in. */
  root: string
  /** `major:minor` of the mounted filesystem, to detect a mid-sample mount swap. */
  majorMinor: string
  /** mountinfo field 1: a re-mount keeps device/root/path but gets a new mount id. */
  mountId: string
  controllers: Set<string>
  fsType: string
}

/** Stable identity of a cgroup mount for mid-sample change detection (includes re-mount id). */
export function mountIdentity(entry: MountEntry): string {
  return `${entry.mountId}|${entry.majorMinor}|${entry.fsType}|${entry.root}|${entry.mountPoint}`
}

function unescapeMountField(field: string): string {
  return field.replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\134/g, '\\')
}

/** cgroup mounts (v1 and v2) with root, device and controller metadata. */
export function parseCgroupMounts(mountinfo: string): MountEntry[] {
  const entries: MountEntry[] = []
  for (const line of mountinfo.split('\n')) {
    const separator = line.indexOf(' - ')
    if (separator === -1) {
      continue
    }
    const left = line.slice(0, separator).split(' ')
    const right = line.slice(separator + 3).split(' ')
    if (left.length < 6 || (right[0] !== 'cgroup' && right[0] !== 'cgroup2')) {
      continue
    }
    entries.push({
      mountId: left[0],
      majorMinor: left[2],
      root: unescapeMountField(left[3]),
      mountPoint: unescapeMountField(left[4]),
      controllers: new Set(
        (right[2] ?? '')
          .split(',')
          .filter((controller) => controller !== '' && controller !== 'rw' && controller !== 'ro')
      ),
      fsType: right[0]
    })
  }
  return entries
}

/**
 * True when a cgroup path has a `..` segment that would escape a cgroup namespace.
 * Checked before normalization so `/../outside` is rejected instead of rewritten to `/outside`.
 */
export function hasEscapingParentSegment(cgroupPath: string): boolean {
  return cgroupPath.split('/').includes('..')
}

/** Relative path from the cgroup namespace root; null for root itself or a path that escapes it. */
export function guestRelativePath(guestPath: string): string | null {
  if (!guestPath.startsWith('/') || hasEscapingParentSegment(guestPath)) {
    return null
  }
  const normalized = path.posix.normalize(guestPath)
  if (normalized === '/' || !normalized.startsWith('/')) {
    return null
  }
  return normalized
}

function stripRootPrefix(cgroupPath: string, root: string): string | null {
  if (root === '/') {
    return cgroupPath
  }
  if (cgroupPath === root) {
    return '/'
  }
  return cgroupPath.startsWith(`${root}/`) ? cgroupPath.slice(root.length) : null
}

/**
 * Directory inside a cgroup mount for a cgroup path from `/proc/<pid>/cgroup`.
 * The mount's root is subtracted so a mount rooted at `/guest` is never joined twice.
 */
export function mountRelativePath(entry: MountEntry, cgroupPath: string): string | null {
  if (hasEscapingParentSegment(cgroupPath) || hasEscapingParentSegment(entry.root)) {
    return null
  }
  if (cgroupPath === '/') {
    return entry.mountPoint
  }
  const relative = stripRootPrefix(cgroupPath, entry.root) ?? cgroupPath
  if (relative === '/') {
    return entry.mountPoint
  }
  const normalized = guestRelativePath(relative)
  return normalized === null ? null : `${entry.mountPoint}${normalized}`
}

// A container leaf segment: docker-<id>.scope, libpod-..., crio-..., cri-containerd-<id>.scope.
const CONTAINER_SCOPE_SEGMENT =
  /^(?:docker-|libpod-|crio-|cri-containerd-|lxc\.payload\.)[\w.-]*\.scope$/
// Runtime directories whose next segment is the container id: /docker/<id>, /libpod/<id>, /lxc/<name>.
const RUNTIME_ID_PARENT: Record<string, true> = {
  docker: true,
  libpod: true,
  podman: true,
  lxc: true
}
const KUBEPODS_SEGMENT = /^kubepods[^/]*$/
// Kubernetes QoS classes and pod groups (cgroupfs dirs or systemd slices), never a container.
// A Guaranteed pod has no QoS level: `kubepods-pod<uid>.slice` sits directly under kubepods.
const KUBE_QOS_SEGMENT = /^(?:besteffort|burstable)$/
const KUBE_POD_SEGMENT =
  /^(?:kubepods-(?:(?:besteffort|burstable)(?:-pod[\w.-]*)?|pod[\w.-]*)\.slice|pod[\w.-]*)$/
// The container leaf inside a Kubernetes pod scope.
const KUBE_CONTAINER_LEAF = /^(?:cri-containerd|docker|crio|libpod|containerd)-[\w.-]+\.scope$/

function isKubeQosOrPodSegment(segment: string): boolean {
  return KUBE_QOS_SEGMENT.test(segment) || KUBE_POD_SEGMENT.test(segment)
}

/**
 * Container boundary inside a kubepods subtree, or null when only QoS/pod levels are visible.
 * Kubernetes puts QoS (besteffort/burstable), pod, then the container leaf under kubepods;
 * measuring the QoS or pod group would double-count every container in it.
 */
function kubepodsContainerBoundary(segments: readonly string[], startIndex: number): string | null {
  // Up to two grouping levels may precede the container leaf: a QoS class
  // (besteffort/burstable, with or without the `kubepods-…slice` suffix) and a pod scope/uid.
  // Any other segment means the shape is unrecognized and the container boundary is unprovable.
  let grouping = 0
  for (let i = startIndex + 1; i < segments.length; i++) {
    const segment = segments[i]
    if (KUBE_CONTAINER_LEAF.test(segment)) {
      return `/${segments.slice(0, i + 1).join('/')}`
    }
    if (!isKubeQosOrPodSegment(segment) || grouping >= 2) {
      return null
    }
    grouping += 1
  }
  return null
}

/** True when any segment of a cgroup path is a `kubepods` level, whatever lies below it. */
export function hasKubepodsSegment(cgroupPath: string): boolean {
  return cgroupPath.split('/').some((segment) => KUBEPODS_SEGMENT.test(segment))
}

/**
 * True when a cgroup path names only a Kubernetes QoS/pod aggregate group (e.g.
 * `/kubepods/burstable`, `/kubepods.slice/kubepods-burstable.slice/kubepods-burstable-pod1.slice`)
 * with no container leaf below it. Such a group aggregates many containers and is never a guest
 * root: a container whose PID 1 sits there must fail closed rather than be measured as one.
 */
export function isKubeAggregatePath(cgroupPath: string): boolean {
  if (!cgroupPath.startsWith('/') || hasEscapingParentSegment(cgroupPath)) {
    return false
  }
  const segments = cgroupPath.split('/').filter((segment) => segment !== '')
  const kubeIndex = segments.findIndex((segment) => KUBEPODS_SEGMENT.test(segment))
  if (kubeIndex === -1) {
    return false
  }
  // Everything below `kubepods` is a QoS class or pod scope and no container leaf exists.
  return segments.slice(kubeIndex + 1).every((segment) => isKubeQosOrPodSegment(segment))
}

/**
 * Positively identified container cgroup boundary in a PID 1 cgroup path, or null.
 * The boundary is the container's own root, never a child slice such as a service scope,
 * and never a Kubernetes QoS/pod ancestor.
 */
export function containerRuntimeBoundary(cgroupPath: string): string | null {
  if (!cgroupPath.startsWith('/') || hasEscapingParentSegment(cgroupPath)) {
    return null
  }
  const segments = cgroupPath.split('/').filter((segment) => segment !== '')
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]
    let consumed = 0
    if (CONTAINER_SCOPE_SEGMENT.test(segment) || segment.startsWith('lxc.payload.')) {
      consumed = 1
    } else if (RUNTIME_ID_PARENT[segment] === true && segments[i + 1] !== undefined) {
      consumed = 2
    } else if (KUBEPODS_SEGMENT.test(segment)) {
      // Only a real container leaf under kubepods counts; QoS and pod groups are not containers.
      const leaf = kubepodsContainerBoundary(segments, i)
      return leaf === null || guestRelativePath(leaf) === null ? null : leaf
    }
    if (consumed === 0) {
      continue
    }
    const boundary = `/${segments.slice(0, i + consumed).join('/')}`
    return guestRelativePath(boundary) === null ? null : boundary
  }
  return null
}

/**
 * Percent of the effective allocation used over the window. Accepts an exact rational
 * allocation, or a plain core count for standalone use.
 *
 * `0` only for a proven idle window (`deltaUsageNanos === 0n`). Positive usage below the
 * 0.1% display floor stays a small positive fraction (`0.001..0.099`) so the API separates
 * idle (`0`), sub-floor (`<0.1`) and normal (`>=0.1`) without IEEE-754 boundary drift: the
 * 0.1% test is `deltaUsageNanos * 1000n * den >= deltaWallNanos * num` in BigInt.
 */
export function computeContainerCpuUsagePercent(
  deltaUsageNanos: bigint,
  deltaWallNanos: bigint,
  effectiveCores: number | CpuCores
): number | null {
  const cores =
    typeof effectiveCores === 'number' ? rationalFromNumber(effectiveCores) : effectiveCores
  if (cores === null || cores.num <= 0n || cores.den <= 0n) {
    return null
  }
  if (deltaUsageNanos < 0n || deltaWallNanos <= 0n) {
    return null
  }
  if (deltaUsageNanos === 0n) {
    return 0
  }
  const divisor = deltaWallNanos * cores.num
  const scaledUsage = deltaUsageNanos * cores.den
  if (scaledUsage >= divisor) {
    return 100
  }
  if (scaledUsage * 1000n >= divisor) {
    // Tenths of a percent, rounded half-up, all in BigInt: 300_000ns / 100ms / 3 cores → 0.1.
    // scaledUsage < divisor keeps tenths ≤ 999, so no upper clamp is needed here.
    const tenths = (scaledUsage * 1000n + divisor / 2n) / divisor
    return Number(tenths) / 10
  }
  // Below 0.1%: milli-percent (0.001..0.099), truncated toward zero. `scaledUsage * 1000n <
  // divisor` bounds milliPercent to 99, so only the lower bound needs clamping (a tiny positive
  // usage must not collapse to 0.000 via Number(milliPercent) / 1000 → 0).
  const milliPercent = (scaledUsage * 100_000n) / divisor
  return Math.max(0.001, Number(milliPercent) / 1000)
}
