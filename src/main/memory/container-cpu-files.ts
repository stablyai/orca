import { access, readFile, readlink } from 'node:fs/promises'
import path from 'node:path'
import type { ContainerCpuLimitBasis } from '#shared/diagnostics/process-stats-types'
import {
  containerRuntimeBoundary,
  hasEscapingParentSegment,
  hasKubepodsSegment,
  isKubeAggregatePath,
  mountIdentity,
  mountRelativePath,
  parseCgroupV1Paths,
  parseCgroupMounts,
  parseCgroupV2Path,
  type CpuCores,
  type MountEntry
} from './container-cpu-paths'

export { readV1Sample, readV2Sample } from './container-cpu-read'

/** The init (host) cgroup namespace inode; a shared link to it never proves a private ns. */
const PROC_CGROUP_INIT_INO = 'cgroup:[4026531835]'
const CGROUP_NS_LINK = /^cgroup:\[\d+\]$/

export type ContainerCpuDeps = {
  platform?: NodeJS.Platform
  readFile?: (filePath: string) => Promise<string>
  /** Symlink target reader for `/proc/<pid>/ns/<ns>`; namespace links are not readable files. */
  readLink?: (linkPath: string) => Promise<string>
  exists?: (filePath: string) => Promise<boolean>
  nowNs?: () => bigint
  procRoot?: string
  rootDir?: string
  /** Cancellation checked at every read checkpoint; an aborted probe stops its I/O. */
  signal?: AbortSignal
}

export type ResolvedDeps = {
  platform: NodeJS.Platform
  readFile: (filePath: string) => Promise<string>
  readLink: (linkPath: string) => Promise<string>
  exists: (filePath: string) => Promise<boolean>
  nowNs: () => bigint
  procRoot: string
  rootDir: string
  signal?: AbortSignal
}

/** A read distinguishes a missing file (ENOENT) from an existing file we fail to read. */
export type ReadResult = { kind: 'ok'; text: string } | { kind: 'missing' } | { kind: 'error' }

export type V2Scope = {
  kind: 'v2'
  guestRoot: string
  mount: MountEntry
}

export type V1Scope = {
  kind: 'v1'
  cpuacctPath: string
  cpuPath: string
  cpusetPath: string
  mounts: { cpuacct: MountEntry; cpu: MountEntry; cpuset: MountEntry }
}

export type Scope = V2Scope | V1Scope | { kind: 'unknown' }

export type Limit = {
  /** Effective allocation as an exact rational (cpuset count or quota/period). */
  allocation: CpuCores
  basis: ContainerCpuLimitBasis
  /** Mount identity, scope paths, cpuset source and quota chain; any change fails closed. */
  signature: string
}

export type Reading = Limit & { usageNanos: bigint }

export type ContainerCpuProbe = {
  scope: Scope
  before: Reading | null
  /** Monotonic ns at the midpoint of the start counter read; matched by finish. */
  startedAtNs: bigint
}

async function defaultExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

export function resolveDeps(deps: ContainerCpuDeps): ResolvedDeps {
  return {
    platform: deps.platform ?? process.platform,
    readFile: deps.readFile ?? ((filePath) => readFile(filePath, 'utf8')),
    readLink: deps.readLink ?? ((linkPath) => readlink(linkPath)),
    exists: deps.exists ?? defaultExists,
    nowNs: deps.nowNs ?? (() => process.hrtime.bigint()),
    procRoot: deps.procRoot ?? '/proc',
    rootDir: deps.rootDir ?? '/',
    signal: deps.signal
  }
}

function errnoCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

/** Raised when a read was abandoned because the signal aborted first. */
const ABORTED = Symbol('aborted')

/**
 * Resolves with `promise`'s value, or rejects with `ABORTED` as soon as `signal` aborts.
 * The abort listener is removed in both outcomes, and a discarded in-flight promise gets a
 * `.catch` so a late rejection cannot surface as an unhandledRejection.
 */
export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  if (signal.aborted) {
    promise.catch(() => undefined)
    return Promise.reject(ABORTED)
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(ABORTED)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

export async function readTextChecked(deps: ResolvedDeps, filePath: string): Promise<ReadResult> {
  if (deps.signal?.aborted) {
    return { kind: 'error' }
  }
  try {
    return { kind: 'ok', text: await raceWithAbort(deps.readFile(filePath), deps.signal) }
  } catch (error) {
    // ENOENT is true absence; EACCES, aborts and unknown errors mean the value is unproven.
    const code = errnoCode(error)
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'error' }
  }
}

/** `denied` is EACCES only: the link exists but this process may not inspect its owner. */
type LinkResult = { kind: 'ok'; target: string } | { kind: 'denied' } | { kind: 'error' }

async function readLinkChecked(deps: ResolvedDeps, linkPath: string): Promise<LinkResult> {
  if (deps.signal?.aborted) {
    return { kind: 'error' }
  }
  try {
    const target = await raceWithAbort(deps.readLink(linkPath), deps.signal)
    return { kind: 'ok', target: target.trim() }
  } catch (error) {
    return errnoCode(error) === 'EACCES' ? { kind: 'denied' } : { kind: 'error' }
  }
}

async function readText(deps: ResolvedDeps, filePath: string): Promise<string | null> {
  const result = await readTextChecked(deps, filePath)
  return result.kind === 'ok' ? result.text : null
}

async function exists(deps: ResolvedDeps, filePath: string): Promise<boolean> {
  if (deps.signal?.aborted) {
    return false
  }
  try {
    return await raceWithAbort(deps.exists(filePath), deps.signal)
  } catch {
    return false
  }
}

function v2MountFor(mounts: readonly MountEntry[]): MountEntry | null {
  return mounts.find((entry) => entry.fsType === 'cgroup2') ?? null
}

function v1MountFor(mounts: readonly MountEntry[], controller: string): MountEntry | null {
  return (
    mounts.find((entry) => entry.fsType === 'cgroup' && entry.controllers.has(controller)) ?? null
  )
}

/** True when the cgroup2 mount owns the CPU controller (`cgroup.controllers` lists `cpu`). */
async function v2OwnsCpu(deps: ResolvedDeps, mount: MountEntry): Promise<boolean> {
  const controllers = await readText(deps, `${mount.mountPoint}/cgroup.controllers`)
  return controllers !== null && controllers.split(/\s+/).includes('cpu')
}

type MembershipProof = {
  markers: boolean
  /**
   * Private cgroup namespace: this process's cgroup namespace link is NOT the init (host)
   * namespace `cgroup:[4026531835]`, and PID 1 shares it (or PID 1's link is EACCES in a marked
   * container). The init namespace proves nothing about container isolation.
   */
  privateNamespace: boolean
}

/**
 * True when this process is in a non-init cgroup namespace that PID 1 shares. A bare host (and a
 * container that shares the host cgroup namespace) shows `cgroup:[4026531835]`, which never
 * proves a private namespace.
 * A non-root worker cannot read a root PID 1's link (EACCES from the ptrace access check).
 * Container markers stand in for it then, so an unmarked `unshare -C` on a bare host is never a
 * guest. A PID 1 outside this namespace's root still fails closed: its cgroup path has `..`.
 */
async function privateCgroupNamespaceProof(deps: ResolvedDeps, markers: boolean): Promise<boolean> {
  const selfNs = await readLinkChecked(deps, `${deps.procRoot}/self/ns/cgroup`)
  if (
    selfNs.kind !== 'ok' ||
    !CGROUP_NS_LINK.test(selfNs.target) ||
    selfNs.target === PROC_CGROUP_INIT_INO
  ) {
    return false
  }
  const pid1Ns = await readLinkChecked(deps, `${deps.procRoot}/1/ns/cgroup`)
  if (pid1Ns.kind === 'ok') {
    return pid1Ns.target === selfNs.target
  }
  return pid1Ns.kind === 'denied' && markers
}

type MountRootVerdict =
  /** The mount root names a verified runtime container boundary. */
  | { kind: 'container' }
  /** A Kubernetes QoS/pod aggregate or other non-container slice: fail closed, never measure it. */
  | { kind: 'rejected' }
  /** Not a container mount and not an aggregate: usable only with a private cgroup namespace. */
  | { kind: 'slice' }

/**
 * Classifies a non-root mountinfo root.
 * - A Kubernetes QoS/pod aggregate (e.g. `/kubepods/burstable`) is rejected outright: it
 *   aggregates many containers and must never be measured, not even under a private namespace.
 * - A verified runtime container boundary (`/docker/<id>`, `/system.slice/docker-<id>.scope`,
 *   a kubepods container leaf) is the container's own root.
 * - Any other path through `kubepods` has no verified container leaf and is rejected too.
 * - Anything else (`/system.slice`, a bare host slice) is a slice, not a container root.
 */
function classifyMountRoot(root: string): MountRootVerdict | null {
  if (root === '/' || !root.startsWith('/')) {
    return null
  }
  if (isKubeAggregatePath(root)) {
    return { kind: 'rejected' }
  }
  if (containerRuntimeBoundary(root) !== null) {
    return { kind: 'container' }
  }
  return hasKubepodsSegment(root) ? { kind: 'rejected' } : { kind: 'slice' }
}

/** Resolves a non-root mount root for a v2/v1 guest, failing closed on aggregates and slices. */
function resolveMountRootGuest(
  root: string,
  privateNamespace: boolean,
  markers: boolean
): { kind: 'guest' } | { kind: 'unknown' } | { kind: 'omit' } {
  const verdict = classifyMountRoot(root)
  if (verdict === null) {
    return privateNamespace || markers ? { kind: 'unknown' } : { kind: 'omit' }
  }
  if (verdict.kind === 'rejected') {
    return { kind: 'unknown' }
  }
  if (verdict.kind === 'container') {
    return { kind: 'guest' }
  }
  // A bare slice mount is a guest root only inside a proven private cgroup namespace with markers.
  return privateNamespace && markers ? { kind: 'guest' } : { kind: 'omit' }
}

async function detectV2Scope(
  deps: ResolvedDeps,
  mount: MountEntry,
  pid1Path: string | undefined,
  proof: MembershipProof
): Promise<V2Scope | { kind: 'unknown' } | undefined> {
  if (!(await v2OwnsCpu(deps, mount))) {
    return undefined
  }
  const { markers, privateNamespace } = proof
  if (
    (pid1Path !== undefined && hasEscapingParentSegment(pid1Path)) ||
    hasEscapingParentSegment(mount.root)
  ) {
    // `/../outside` names a cgroup above the namespace; never normalize it into a valid path.
    return markers || privateNamespace ? { kind: 'unknown' } : undefined
  }
  if (pid1Path !== undefined && isKubeAggregatePath(pid1Path)) {
    // A QoS/pod aggregate is never a container boundary, marker or not: fail closed, not omit.
    return { kind: 'unknown' }
  }
  const boundary =
    pid1Path === undefined || pid1Path === '/' ? null : containerRuntimeBoundary(pid1Path)
  if (boundary !== null) {
    const guestRoot = mountRelativePath(mount, boundary)
    return guestRoot === null ? { kind: 'unknown' } : { kind: 'v2', guestRoot, mount }
  }
  if (pid1Path !== undefined && hasKubepodsSegment(pid1Path)) {
    // Unrecognized kubepods path with no verified container leaf: fail closed before fallbacks.
    return { kind: 'unknown' }
  }
  // A non-root mount root is gated by the same rules as PID 1: aggregates fail closed, verified
  // container boundaries are guest roots, bare slices need a marked private namespace.
  if (mount.root !== '/') {
    const resolved = resolveMountRootGuest(mount.root, privateNamespace, markers)
    if (resolved.kind === 'guest') {
      return { kind: 'v2', guestRoot: mount.mountPoint, mount }
    }
    return resolved.kind === 'unknown' ? { kind: 'unknown' } : undefined
  }
  // Mount root `/` is the guest root only when markers AND a private cgroup namespace prove it.
  // Markers alone on a host-visible mount are ambiguous: fail closed as unknown, never the host.
  if (markers && privateNamespace) {
    return { kind: 'v2', guestRoot: mount.mountPoint, mount }
  }
  return markers || privateNamespace ? { kind: 'unknown' } : undefined
}

type V1Controller = 'cpuacct' | 'cpu' | 'cpuset'

type V1Resolved = {
  path: string
  mount: MountEntry
}

/** Resolves one v1 controller against its own mount and its own `/proc/1/cgroup` path. */
function resolveV1Controller(
  mounts: readonly MountEntry[],
  pid1Paths: Map<string, string>,
  controller: V1Controller,
  proof: MembershipProof
): V1Resolved | { kind: 'unknown' } | undefined {
  const mount = v1MountFor(mounts, controller)
  const path = pid1Paths.get(controller)
  if (!mount || path === undefined) {
    // No such v1 controller mount at all: not necessarily a container (markers are checked by
    // the caller's final fallback), so report "absent" rather than failing closed here.
    return undefined
  }
  if (hasEscapingParentSegment(path) || hasEscapingParentSegment(mount.root)) {
    return { kind: 'unknown' }
  }
  const aggregate = isKubeAggregatePath(path)
  const boundary = aggregate ? null : containerRuntimeBoundary(path)
  if (aggregate) {
    return { kind: 'unknown' }
  }
  if (boundary !== null) {
    return { path: boundary, mount }
  }
  if (hasKubepodsSegment(path)) {
    // Unrecognized kubepods path with no verified container leaf: fail closed before fallbacks.
    return { kind: 'unknown' }
  }
  // A non-root mount root is classified BEFORE any "PID 1 at /" shortcut: a marked private
  // namespace never licenses an aggregate/slice mount root (e.g. /kubepods/burstable).
  if (mount.root !== '/') {
    const resolved = resolveMountRootGuest(mount.root, proof.privateNamespace, proof.markers)
    if (resolved.kind === 'guest') {
      return { path: '/', mount }
    }
    return resolved.kind === 'unknown' ? { kind: 'unknown' } : undefined
  }
  // Same guest-root fallback as v2: PID 1 may sit in a child such as `/init.scope`, and the
  // guest root (never that child) is what gets sampled.
  if (proof.markers && proof.privateNamespace) {
    return { path: '/', mount }
  }
  return proof.markers || proof.privateNamespace ? { kind: 'unknown' } : undefined
}

function detectV1Scope(
  mounts: readonly MountEntry[],
  pid1Paths: Map<string, string>,
  proof: MembershipProof
): V1Scope | { kind: 'unknown' } | undefined {
  const cpuacct = resolveV1Controller(mounts, pid1Paths, 'cpuacct', proof)
  if (cpuacct === undefined) {
    return undefined
  }
  if ('kind' in cpuacct) {
    return cpuacct
  }
  const cpu = resolveV1Controller(mounts, pid1Paths, 'cpu', proof)
  if (cpu === undefined) {
    return { kind: 'unknown' }
  }
  if ('kind' in cpu) {
    return cpu
  }
  const cpuset = resolveV1Controller(mounts, pid1Paths, 'cpuset', proof)
  if (cpuset === undefined) {
    return { kind: 'unknown' }
  }
  if ('kind' in cpuset) {
    return cpuset
  }
  if (
    mountRelativePath(cpuacct.mount, cpuacct.path) === null ||
    mountRelativePath(cpu.mount, cpu.path) === null ||
    mountRelativePath(cpuset.mount, cpuset.path) === null
  ) {
    return { kind: 'unknown' }
  }
  return {
    kind: 'v1',
    cpuacctPath: cpuacct.path,
    cpuPath: cpu.path,
    cpusetPath: cpuset.path,
    mounts: { cpuacct: cpuacct.mount, cpu: cpu.mount, cpuset: cpuset.mount }
  }
}

/** The `container=` value PID 1 was started with, or null when it has none we can read. */
async function pid1ContainerManager(deps: ResolvedDeps): Promise<string | null> {
  const environ = await readText(deps, `${deps.procRoot}/1/environ`)
  const entry = environ?.split('\0').find((value) => value.startsWith('container='))
  const fromEnviron = entry?.slice('container='.length).trim()
  if (fromEnviron !== undefined && fromEnviron !== '') {
    return fromEnviron
  }
  // A non-root worker cannot read a root PID 1's environ (0400); systemd republishes it here.
  const published = await readText(deps, path.posix.join(deps.rootDir, 'run/systemd/container'))
  const fromSystemd = published?.trim()
  return fromSystemd === undefined || fromSystemd === '' ? null : fromSystemd
}

async function detectContainer(deps: ResolvedDeps): Promise<Scope | undefined> {
  if (deps.platform !== 'linux') {
    return undefined
  }
  const manager = await pid1ContainerManager(deps)
  if (manager === 'wsl') {
    // WSL2 labels the whole distro VM, which is this machine's host and not a container guest.
    return undefined
  }
  const markers =
    manager !== null ||
    (await exists(deps, path.posix.join(deps.rootDir, '.dockerenv'))) ||
    (await exists(deps, path.posix.join(deps.rootDir, 'run/.containerenv')))
  const mountinfoResult = await readTextChecked(deps, `${deps.procRoot}/self/mountinfo`)
  const pid1Result = await readTextChecked(deps, `${deps.procRoot}/1/cgroup`)
  const pid1Cgroup = pid1Result.kind === 'ok' ? pid1Result.text : null
  const pid1V2 = pid1Cgroup === null ? undefined : (parseCgroupV2Path(pid1Cgroup) ?? undefined)
  const privateNamespace = await privateCgroupNamespaceProof(deps, markers)
  const proof: MembershipProof = { markers, privateNamespace }
  const pid1V1 = pid1Cgroup === null ? new Map<string, string>() : parseCgroupV1Paths(pid1Cgroup)
  // A runtime container path in PID 1 proves membership even without environment markers;
  // neither a shared namespace link nor a private namespace alone proves membership.
  const runtimeProven =
    (pid1V2 !== undefined && containerRuntimeBoundary(pid1V2) !== null) ||
    [...pid1V1.values()].some((value) => containerRuntimeBoundary(value) !== null)
  const proven = markers || runtimeProven
  if (mountinfoResult.kind !== 'ok' || pid1Result.kind !== 'ok') {
    return proven ? { kind: 'unknown' } : undefined
  }
  const mounts = parseCgroupMounts(mountinfoResult.text)
  const v2Mount = v2MountFor(mounts)
  if (v2Mount !== null) {
    const scope = await detectV2Scope(deps, v2Mount, pid1V2, proof)
    if (scope !== undefined) {
      return scope
    }
  }
  const v1Scope = detectV1Scope(mounts, pid1V1, proof)
  if (v1Scope !== undefined) {
    return v1Scope
  }
  // A proven container whose cgroup scope cannot be resolved fails closed as unknown/null;
  // a private namespace alone with only a plain slice mount proves nothing, so it is omitted.
  return proven ? { kind: 'unknown' } : undefined
}

export function sameScope(before: Scope, after: Scope | undefined): boolean {
  if (!after || before.kind !== after.kind) {
    return false
  }
  if (before.kind === 'v2' && after.kind === 'v2') {
    return (
      before.guestRoot === after.guestRoot &&
      mountIdentity(before.mount) === mountIdentity(after.mount)
    )
  }
  if (before.kind === 'v1' && after.kind === 'v1') {
    return (
      before.cpuacctPath === after.cpuacctPath &&
      before.cpuPath === after.cpuPath &&
      before.cpusetPath === after.cpusetPath &&
      mountIdentity(before.mounts.cpuacct) === mountIdentity(after.mounts.cpuacct) &&
      mountIdentity(before.mounts.cpu) === mountIdentity(after.mounts.cpu) &&
      mountIdentity(before.mounts.cpuset) === mountIdentity(after.mounts.cpuset)
    )
  }
  return false
}

export { detectContainer }
