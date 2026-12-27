import { constants, type Stats } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import {
  getAgentExecutableStaticIdentity,
  type AgentExecutableStaticIdentity
} from '#shared/agent-launch/catalog/agent-executable-identity'
import {
  readExecutableFileIdentity,
  type ExecutableFileIdentity
} from './local-agent-executable-resolution'
import {
  resolveEnvFileStamps,
  resolveLocalStaticTarget,
  type LocalExecutableStaticIdentityInput
} from './agent-executable-static-target'

const READ_CHUNK_BYTES = 256 * 1024
const READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK
const MAX_CACHE_ENTRIES = 64

const staticIdentityCache = new Map<string, boolean>()
const staticReadsInFlight = new Map<string, Promise<boolean | null>>()
let staticInvalidationGeneration = 0

function setBoundedCache(key: string, verified: boolean): void {
  if (staticIdentityCache.has(key)) {
    staticIdentityCache.delete(key)
  } else if (staticIdentityCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = staticIdentityCache.keys().next().value
    if (oldest !== undefined) {
      staticIdentityCache.delete(oldest)
    }
  }
  staticIdentityCache.set(key, verified)
}

function matchesFileIdentity(stats: Stats, expected: Stats): boolean {
  return (
    stats.isFile() &&
    stats.dev === expected.dev &&
    stats.ino === expected.ino &&
    stats.size === expected.size &&
    stats.mtimeMs === expected.mtimeMs &&
    stats.ctimeMs === expected.ctimeMs &&
    stats.mode === expected.mode
  )
}

async function pathStillPointsTo(
  filePath: string,
  identity: ExecutableFileIdentity
): Promise<boolean> {
  try {
    const canonicalPath = await realpath(filePath)
    return (
      canonicalPath === identity.canonicalPath &&
      matchesFileIdentity(await stat(canonicalPath), identity.stats)
    )
  } catch {
    return false
  }
}

async function scanFileForStaticMarkers(
  filePath: string,
  identity: AgentExecutableStaticIdentity,
  expected: ExecutableFileIdentity
): Promise<boolean | null> {
  const rejectMarkers = identity.rejectMarkers.map((marker) => marker.toLowerCase())
  const cliMarkers = identity.cliMarkers.map((marker) => marker.toLowerCase())
  const identityMarkers = identity.identityMarkers.map((marker) => marker.toLowerCase())
  const maxMarkerLength = Math.max(
    1,
    ...rejectMarkers.map((marker) => marker.length),
    ...cliMarkers.map((marker) => marker.length),
    ...identityMarkers.map((marker) => marker.length)
  )
  if (!(await pathStillPointsTo(filePath, expected))) {
    return null
  }
  const size = expected.stats.size
  const buffer = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, Math.max(1, size)))
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(expected.canonicalPath, READ_FLAGS)
    if (!matchesFileIdentity(await handle.stat(), expected.stats)) {
      return null
    }
    let position = 0
    let carry = ''
    let cliFound = false
    let identityFound = false
    let rejected = false
    while (position < size) {
      const length = Math.min(buffer.length, size - position)
      const { bytesRead } = await handle.read(buffer, 0, length, position)
      if (bytesRead <= 0) {
        return null
      }
      position += bytesRead
      const chunk = buffer.subarray(0, bytesRead).toString('latin1').toLowerCase()
      const text = carry + chunk
      if (rejectMarkers.some((marker) => text.includes(marker))) {
        rejected = true
        break
      }
      if (!cliFound && cliMarkers.some((marker) => text.includes(marker))) {
        cliFound = true
      }
      if (!identityFound && identityMarkers.some((marker) => text.includes(marker))) {
        identityFound = true
      }
      carry = maxMarkerLength > 1 ? text.slice(-(maxMarkerLength - 1)) : ''
    }
    if (
      !matchesFileIdentity(await handle.stat(), expected.stats) ||
      !(await pathStillPointsTo(filePath, expected))
    ) {
      return null
    }
    return rejected ? false : cliFound && identityFound
  } catch {
    return null
  } finally {
    await handle?.close().catch(() => {})
  }
}

/** Read-only static identity verification with a bounded cache keyed by fresh file and env stamps. */
export async function verifyLocalExecutableStaticIdentity(
  input: LocalExecutableStaticIdentityInput
): Promise<boolean | null> {
  const identity = getAgentExecutableStaticIdentity(input.agent)
  if (!identity) {
    return true
  }
  const target = await resolveLocalStaticTarget(input)
  if (!target) {
    return null
  }
  const targetIdentity = await readExecutableFileIdentity(target.filePath)
  if (!targetIdentity) {
    return null
  }
  const envFileResult = await resolveEnvFileStamps(target.envFiles, target.platform, input.cwd)
  if (!envFileResult) {
    return null
  }
  if (!envFileResult.valid) {
    return false
  }
  const cacheKey = JSON.stringify([input.agent, targetIdentity.stamp, envFileResult.stamps])
  const cached = staticIdentityCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }
  const generation = staticInvalidationGeneration
  const inFlightKey = `${generation}:${cacheKey}`
  const existing = staticReadsInFlight.get(inFlightKey)
  if (existing) {
    return existing
  }
  const run = (async () => {
    const verified = await scanFileForStaticMarkers(target.filePath, identity, targetIdentity)
    if (verified !== null && generation === staticInvalidationGeneration) {
      setBoundedCache(cacheKey, verified)
    }
    return verified
  })()
  staticReadsInFlight.set(inFlightKey, run)
  try {
    return await run
  } finally {
    if (staticReadsInFlight.get(inFlightKey) === run) {
      staticReadsInFlight.delete(inFlightKey)
    }
  }
}

/** Drop cached static identity verdicts on explicit identity refresh or test reset. */
export function invalidateLocalExecutableStaticIdentityCache(): void {
  staticInvalidationGeneration += 1
  staticIdentityCache.clear()
  staticReadsInFlight.clear()
}

/** @internal - tests need an isolated static identity cache between cases. */
export function _resetLocalExecutableStaticIdentityCache(): void {
  invalidateLocalExecutableStaticIdentityCache()
}
