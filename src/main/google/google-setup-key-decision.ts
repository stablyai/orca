import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import type { GoogleSetupKeyDownloadDeps } from './google-setup-key-download'

// A canceled relay can release its bytes while the original run is still being saved.
export function reportDownload(
  deps: GoogleSetupKeyDownloadDeps,
  target: GoogleSetupRun | Promise<GoogleSetupRun | null>,
  reason?: string
): void {
  void Promise.resolve(target)
    .then(
      (run) => run && (reason === undefined ? deps.keyArrived(run) : deps.keyRefused(run, reason))
    )
    .catch((error: unknown) => {
      console.warn('[google-setup] could not report the key download', error)
    })
}

export async function savedDownloadRun(
  deps: GoogleSetupKeyDownloadDeps,
  decision: Promise<GoogleSetupRun | null>,
  settled?: Promise<unknown>
): Promise<GoogleSetupRun | null> {
  if (!settled) {
    return decision
  }
  // Only a canceled handoff can settle before the claimant returns.
  const saved = await Promise.race([decision, settled.then(() => 'canceled' as const)])
  if (saved === 'canceled') {
    reportDownload(deps, decision, 'the download was canceled.')
    return null
  }
  return saved
}
