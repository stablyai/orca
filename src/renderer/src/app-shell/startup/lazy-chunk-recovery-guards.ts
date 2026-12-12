// Keep the reload guard across landed reloads, but let a surviving document clear its own token.
const RELOAD_GUARD_KEY = 'orca:lazy-chunk-reload-attempted'
// Kept across the session once a replaced-bundle restart runs so reload-landed recovery cannot loop.
const RESTART_GUARD_KEY = 'orca:lazy-chunk-restart-attempted'
// Reloading reevaluates this fallback, giving the new document a different token.
const FALLBACK_RELOAD_TOKEN = `doc-${Math.random().toString(36).slice(2)}`

type ReloadGuardState = 'not-attempted' | 'reload-landed' | 'reload-not-landed' | 'unavailable'
type RestartGuardState = 'not-attempted' | 'attempted' | 'unavailable'

let restartAttemptedThisDocument = false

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

function writeStorageGuard(key: string): boolean {
  try {
    window.sessionStorage.setItem(key, currentDocumentReloadToken())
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
  if (typeof window === 'undefined') {
    return 'unavailable'
  }
  if (restartAttemptedThisDocument) {
    return 'attempted'
  }
  const entry = readStorageGuard(RESTART_GUARD_KEY)
  if (!entry.ok) {
    return 'unavailable'
  }
  return entry.value === null ? 'not-attempted' : 'attempted'
}

export function markChunkRestartAttempted(): boolean {
  if (!writeStorageGuard(RESTART_GUARD_KEY)) {
    // A restart without a durable session guard could loop across reloads, so refuse it.
    return false
  }
  restartAttemptedThisDocument = true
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
