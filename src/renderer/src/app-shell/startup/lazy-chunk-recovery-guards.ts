// Keep the reload guard across landed reloads, but let a surviving document clear its own token.
const RELOAD_GUARD_KEY = 'orca:lazy-chunk-reload-attempted'
// Kept across the session up to MAX_RESTART_ATTEMPTS_PER_SESSION so reload-landed recovery cannot loop.
const RESTART_GUARD_KEY = 'orca:lazy-chunk-restart-attempted'
const MAX_RESTART_ATTEMPTS_PER_SESSION = 2
// Reloading reevaluates this fallback, giving the new document a different token.
const FALLBACK_RELOAD_TOKEN = `doc-${Math.random().toString(36).slice(2)}`

type ReloadGuardState = 'not-attempted' | 'reload-landed' | 'reload-not-landed' | 'unavailable'
type RestartGuardState = 'available' | 'exhausted' | 'unavailable'

let restartAttemptsThisDocument = 0

const recoveryHolds = new Set<symbol>()

/** Protect in-memory work that the reload checkpoint cannot preserve. */
export function holdAutomaticChunkRecovery(): () => void {
  const hold = Symbol()
  recoveryHolds.add(hold)
  if (recoveryHolds.size === 1) {
    publishRecoveryHold(true)
  }
  return () => {
    if (recoveryHolds.delete(hold) && recoveryHolds.size === 0) {
      publishRecoveryHold(false)
    }
  }
}

function publishRecoveryHold(held: boolean): void {
  if (typeof window !== 'undefined') {
    window.api?.app?.setChunkRecoveryHeld?.(held)
  }
}

export function captureChunkRecoveryGuard(canRecover?: () => boolean): () => boolean {
  // A concurrent failure can finish its retries just after the failed Reopen releases its hold.
  const startedWhileHeld = recoveryHolds.size > 0
  return () => !startedWhileHeld && recoveryHolds.size === 0 && canRecover?.() !== false
}

function parseRestartAttemptCount(stored: string | null): number {
  if (stored === null) {
    return 0
  }
  // Only accept non-negative decimal integers; corrupt or legacy tokens exhaust restarts.
  return /^\d+$/.test(stored) ? Number(stored) : MAX_RESTART_ATTEMPTS_PER_SESSION
}

function readSessionRestartAttempts(): number | null {
  const entry = readStorageGuard(RESTART_GUARD_KEY)
  if (!entry.ok) {
    return null
  }
  return Math.max(restartAttemptsThisDocument, parseRestartAttemptCount(entry.value))
}

function currentDocumentReloadToken(): string {
  const timeOrigin = typeof performance === 'undefined' ? Number.NaN : performance.timeOrigin
  return Number.isFinite(timeOrigin) && timeOrigin > 0 ? String(timeOrigin) : FALLBACK_RELOAD_TOKEN
}

function readStorageGuard(key: string): { ok: true; value: string | null } | { ok: false } {
  if (typeof window === 'undefined') {
    return { ok: false }
  }
  try {
    return { ok: true, value: window.sessionStorage.getItem(key) }
  } catch {
    return { ok: false }
  }
}

function writeStorageGuard(key: string, value: string = currentDocumentReloadToken()): boolean {
  try {
    window.sessionStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function removeStorageGuard(key: string): void {
  try {
    window.sessionStorage.removeItem(key)
  } catch {
    // Best effort: a document that cannot clear the guard just forfeits its retry.
  }
}

export function readChunkReloadGuardState(): ReloadGuardState {
  const entry = readStorageGuard(RELOAD_GUARD_KEY)
  if (!entry.ok) {
    // Blocked storage cannot prove prior recovery; refuse reload to prevent corrupt-chunk loops.
    return 'unavailable'
  }
  if (entry.value === null) {
    return 'not-attempted'
  }
  return entry.value === currentDocumentReloadToken() ? 'reload-not-landed' : 'reload-landed'
}

export function markChunkReloadAttempted(): boolean {
  return writeStorageGuard(RELOAD_GUARD_KEY)
}

export function clearChunkReloadGuard(): void {
  removeStorageGuard(RELOAD_GUARD_KEY)
}

export function readChunkRestartGuardState(): RestartGuardState {
  const attempts = readSessionRestartAttempts()
  if (attempts === null) {
    return 'unavailable'
  }
  return attempts < MAX_RESTART_ATTEMPTS_PER_SESSION ? 'available' : 'exhausted'
}

export function markChunkRestartAttempted(): boolean {
  const attempts = readSessionRestartAttempts()
  if (attempts === null || attempts >= MAX_RESTART_ATTEMPTS_PER_SESSION) {
    return false
  }
  const nextAttempts = attempts + 1
  if (!writeStorageGuard(RESTART_GUARD_KEY, String(nextAttempts))) {
    // A restart without a durable session guard could loop across reloads, so refuse it.
    return false
  }
  restartAttemptsThisDocument = nextAttempts
  return true
}

type ReloadBreadcrumbName = 'lazy_chunk_reload' | 'lazy_chunk_reload_vetoed'

export function recordReloadBreadcrumb(
  name: ReloadBreadcrumbName,
  reloadKey: string,
  message: string,
  outcome?: string
): void {
  // Inline best-effort breadcrumbs to keep low-level recovery free of renderer/webview imports for SSR and unit tests.
  try {
    const api = (window as Window & { api?: Window['api'] }).api
    api?.crashReports.recordBreadcrumb({
      name,
      data: { reloadKey, message, ...(outcome === undefined ? {} : { outcome }) }
    })
  } catch {
    // Crash evidence is best-effort and must never mask the original failure.
  }
}

export function isKnownDynamicImportFailure(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }

  if (error.name === 'ChunkLoadError') {
    return true
  }

  // Contain import-time SyntaxError from corrupt chunks; top-level evaluation errors such as JSON.parse are indistinguishable. Stack-frame heuristics vary by V8 and could silently restore crashes.
  if (error.name === 'SyntaxError') {
    return true
  }

  return [
    /failed to fetch dynamically imported module/i,
    /error loading dynamically imported module/i,
    /importing a module script failed/i,
    /failed to load module script/i,
    /loading chunk .+ failed/i,
    /unable to preload css/i,
    /unexpected token/i,
    /unexpected end of (input|script|json)/i
  ].some((pattern) => pattern.test(error.message))
}
