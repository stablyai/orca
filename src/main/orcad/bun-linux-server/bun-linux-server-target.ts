import type { NodeRuntimeTarget } from '#shared/node-runtime/node-runtime-pin'

/** The hosts a Bun server is published for. */
export const BUN_LINUX_SERVER_TARGETS = [
  'linux-x64-glibc',
  'linux-arm64-glibc',
  'darwin-arm64',
  'darwin-x64'
] as const satisfies NodeRuntimeTarget[]

export type BunLinuxServerTarget = (typeof BUN_LINUX_SERVER_TARGETS)[number]

export const isBunLinuxServerTarget = (target: NodeRuntimeTarget): target is BunLinuxServerTarget =>
  BUN_LINUX_SERVER_TARGETS.some((known) => known === target)
