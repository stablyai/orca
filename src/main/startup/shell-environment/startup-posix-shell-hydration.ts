import { delimiter, posix } from 'node:path'
import {
  hydrateShellPath,
  mergePathSegments,
  resolveProfileLoadingShell,
  seedHydratedShellPath,
  type HydrationResult
} from './hydrate-shell-path'
import { captureLoginShellEnvironment } from './login-shell-environment'

/** Packaged POSIX boot captures login-shell env + rc PATH in one shell spawn, falling back to the PATH-only probe. */
export async function hydratePackagedPosixShellEnvironment(): Promise<void> {
  const shell = resolveProfileLoadingShell()
  if (shell && posix.basename(shell).toLowerCase() !== 'nu') {
    const seededHydration = captureLoginShellEnvironment().then((captured): HydrationResult => {
      const rawPath = captured.status === 'captured' ? captured.env.PATH : undefined
      const segments = rawPath
        ? [
            ...new Set(
              rawPath
                .split(delimiter)
                .map((segment) => segment.trim())
                .filter(Boolean)
            )
          ]
        : []
      return segments.length > 0
        ? { ok: true, segments, failureReason: 'none' }
        : { ok: false, segments: [], failureReason: 'empty_path' }
    })
    seedHydratedShellPath(seededHydration)
    const seeded = await seededHydration
    if (seeded.ok) {
      mergePathSegments(seeded.segments)
      return
    }
  }
  const result = await hydrateShellPath()
  if (result.ok) {
    mergePathSegments(result.segments)
  } else {
    // Failed hydration keeps seeded fallbacks, which may differ from shell choice; log the reason for missing-CLI diagnosis.
    console.warn(
      `[shell-path] login-shell probe failed (${result.failureReason}); using seeded PATH`
    )
  }
}
