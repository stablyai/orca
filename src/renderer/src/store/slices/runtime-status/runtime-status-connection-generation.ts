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
