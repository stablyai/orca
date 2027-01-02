/** Select native/compat pinned Node by host glibc floor, or refuse when neither can run. */
import {
  COMPAT_SERVER_TARGET_BASES,
  isCompatServerTarget,
  isNodeRuntimeTarget,
  pinnedNodeRuntimeAsset,
  type CompatServerTarget,
  type NodeRuntimeTarget,
  type ServerTarget
} from '#shared/node-runtime/node-runtime-pin'
import type { GlibcVersion } from '../../node-runtime/linux-libc-probe'

/** Official linux builds of the pinned Node need glibc 2.28. */
export const PINNED_NODE_GLIBC_FLOOR: GlibcVersion = { major: 2, minor: 28 }

/** The unofficial riscv64 build carries non-weak GLIBC_2.38 / GLIBCXX_3.4.32 needs; no slot can lower them. */
export const RISCV64_NODE_GLIBC_FLOOR: GlibcVersion = { major: 2, minor: 38 }

const TARGET_GLIBC_FLOORS: Partial<Record<NodeRuntimeTarget, GlibcVersion>> = {
  'linux-riscv64-glibc': RISCV64_NODE_GLIBC_FLOOR
}

export function pinnedNodeGlibcFloor(target: NodeRuntimeTarget): GlibcVersion {
  return TARGET_GLIBC_FLOORS[target] ?? PINNED_NODE_GLIBC_FLOOR
}

type CompatNodeRuntime = {
  runtimeTarget: CompatServerTarget
  /** The host target this runtime serves, e.g. linux-x64-glibc for a glibc 2.17 build. */
  hostTarget: ServerTarget
  glibcFloor: GlibcVersion
}

const COMPAT_NODE_RUNTIMES: readonly CompatNodeRuntime[] = [
  {
    runtimeTarget: 'linux-x64-glibc217',
    hostTarget: COMPAT_SERVER_TARGET_BASES['linux-x64-glibc217'],
    glibcFloor: { major: 2, minor: 17 }
  }
]

export function isGlibcBelow(version: GlibcVersion, floor: GlibcVersion): boolean {
  return (
    version.major < floor.major || (version.major === floor.major && version.minor < floor.minor)
  )
}

/** Null when no runtime serves the host (an unpinned arch/libc pair, or glibc below every floor); an unreadable glibc keeps the host target. */
export function pinnedRuntimeTargetForHost(facts: {
  target: string
  glibc: GlibcVersion | null
}): NodeRuntimeTarget | null {
  const { glibc } = facts
  if (!isNodeRuntimeTarget(facts.target)) {
    return null
  }
  const target = facts.target
  // Refuse before download and staging: a host under the target's own floor cannot run any runtime for it.
  if (glibc === null || !isGlibcBelow(glibc, pinnedNodeGlibcFloor(target))) {
    return target
  }
  const compat = COMPAT_NODE_RUNTIMES.find(
    (runtime) => runtime.hostTarget === target && !isGlibcBelow(glibc, runtime.glibcFloor)
  )
  return compat?.runtimeTarget ?? null
}

/** Pin default and compatibility runtime hashes so GC cannot collect a runtime another slot still uses. */
export function nodeRuntimeStorePins(target: NodeRuntimeTarget): string[] {
  const hostTarget = isCompatServerTarget(target) ? COMPAT_SERVER_TARGET_BASES[target] : target
  const targets = [
    hostTarget,
    ...COMPAT_NODE_RUNTIMES.filter((runtime) => runtime.hostTarget === hostTarget).map(
      (runtime) => runtime.runtimeTarget
    )
  ]
  return [...new Set(targets.map((pin) => pinnedNodeRuntimeAsset(pin).executableSha256))]
}
