// Usage-limit failures spawned hundreds of sessions on repeated working events (#9705); back off until recovery.
export const FIRST_WORK_GENERATION_RETRY_DELAYS_MS: readonly number[] = [30_000, 120_000, 1_800_000]

type GenerationFailures = { incarnation: string; count: number; retryAt: number }

const failuresByWorkspace = new Map<string, GenerationFailures>()

// Without a checked-out branch every `working` event would re-probe Git; pause automatic attempts.
export const FIRST_WORK_NO_BRANCH_PAUSE_MS = 30_000
export const FIRST_WORK_NO_BRANCH_PAUSE_LIMIT = 512

type NoBranchPause = { incarnation: string; retryAt: number }

// Separate from failure counts: a pause never escalates or shortens the generation backoff.
const pausesByWorkspace = new Map<string, NoBranchPause>()

export function resetFirstWorkGenerationBackoff(): void {
  failuresByWorkspace.clear()
  pausesByWorkspace.clear()
}

/** Gates automatic attempts only; a recreated workspace at the same id starts fresh. */
export function isFirstWorkGenerationBackingOff(
  workspaceId: string,
  incarnation: string,
  now = Date.now()
): boolean {
  return (
    isFailureBackingOff(workspaceId, incarnation, now) || isPaused(workspaceId, incarnation, now)
  )
}

function isPaused(workspaceId: string, incarnation: string, now: number): boolean {
  const pause = pausesByWorkspace.get(workspaceId)
  if (pause && (pause.incarnation !== incarnation || now >= pause.retryAt)) {
    pausesByWorkspace.delete(workspaceId)
    return false
  }
  return pause !== undefined
}

/** Counts from probe completion, so a slow probe cannot shorten the window. */
export function pauseFirstWorkAutomaticAttempts(
  workspaceId: string,
  incarnation: string,
  now = Date.now()
): void {
  pausesByWorkspace.delete(workspaceId)
  pausesByWorkspace.set(workspaceId, { incarnation, retryAt: now + FIRST_WORK_NO_BRANCH_PAUSE_MS })
  // Evicting the oldest pause only permits an early probe.
  for (const oldest of pausesByWorkspace.keys()) {
    if (pausesByWorkspace.size <= FIRST_WORK_NO_BRANCH_PAUSE_LIMIT) {
      return
    }
    pausesByWorkspace.delete(oldest)
  }
}

export function clearFirstWorkAutomaticPause(workspaceId: string): void {
  pausesByWorkspace.delete(workspaceId)
}

function isFailureBackingOff(workspaceId: string, incarnation: string, now: number): boolean {
  const failures = failuresByWorkspace.get(workspaceId)
  if (!failures) {
    return false
  }
  if (failures.incarnation !== incarnation) {
    failuresByWorkspace.delete(workspaceId)
    return false
  }
  return now < failures.retryAt
}

export function recordFirstWorkGenerationFailure(
  workspaceId: string,
  incarnation: string,
  now = Date.now()
): void {
  const previous = failuresByWorkspace.get(workspaceId)
  const count = (previous?.incarnation === incarnation ? previous.count : 0) + 1
  const delays = FIRST_WORK_GENERATION_RETRY_DELAYS_MS
  const delay = delays[Math.min(count, delays.length) - 1] ?? 0
  failuresByWorkspace.set(workspaceId, { incarnation, count, retryAt: now + delay })
}

export function clearFirstWorkGenerationFailures(workspaceId: string): void {
  failuresByWorkspace.delete(workspaceId)
}
