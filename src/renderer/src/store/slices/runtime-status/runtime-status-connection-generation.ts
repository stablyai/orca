const connectionGenerationByEnvironment = new Map<string, number>()
// The runtime the current connection's status names. A leaf beside the counter, so a fence (an
// import's session) can tell its own runtime answering anew from another, without the store.
const recordedRuntimeIdByEnvironment = new Map<string, string>()

export function getRuntimeEnvironmentConnectionGeneration(environmentId: string): number {
  return connectionGenerationByEnvironment.get(environmentId) ?? 0
}

export function advanceRuntimeEnvironmentConnectionGeneration(environmentId: string): number {
  const next = getRuntimeEnvironmentConnectionGeneration(environmentId) + 1
  connectionGenerationByEnvironment.set(environmentId, next)
  // A new connection names no runtime until its status is recorded.
  recordedRuntimeIdByEnvironment.delete(environmentId)
  return next
}

/**
 * The connection generation a fence may hold to: its own if unchanged, or the current one when the
 * connection moved to the runtime the fence's own call proved (a host that call woke answers as a
 * new connection). Null when the connection moved anywhere else, or to no recorded runtime: the
 * fence then ends its operation. The fence checks its pairing revision itself.
 */
export function fencedRuntimeConnectionGeneration(
  environmentId: string,
  fencedGeneration: number,
  provenRuntimeId: string | undefined
): number | null {
  const current = getRuntimeEnvironmentConnectionGeneration(environmentId)
  if (current === fencedGeneration) {
    return current
  }
  return provenRuntimeId !== undefined &&
    recordedRuntimeIdByEnvironment.get(environmentId) === provenRuntimeId
    ? current
    : null
}

export function getRecordedRuntimeEnvironmentRuntimeId(environmentId: string): string | undefined {
  return recordedRuntimeIdByEnvironment.get(environmentId)
}

export function recordRuntimeEnvironmentRuntimeId(
  environmentId: string,
  runtimeId: string | undefined
): void {
  if (runtimeId === undefined) {
    recordedRuntimeIdByEnvironment.delete(environmentId)
  } else {
    recordedRuntimeIdByEnvironment.set(environmentId, runtimeId)
  }
}

export function clearRuntimeEnvironmentConnectionGenerations(): Iterable<string> {
  const environmentIds = [...connectionGenerationByEnvironment.keys()]
  connectionGenerationByEnvironment.clear()
  recordedRuntimeIdByEnvironment.clear()
  return environmentIds
}
