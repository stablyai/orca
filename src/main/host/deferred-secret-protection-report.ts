import { isBrowserEngineSidecarLaunch } from '../runtime/rpc/callers/browser-engine-sidecar-launch'
import { runAfterFirstWindowShown } from '../startup/main-window/first-window-deferral'
import { probeSecretServiceCollectionAsync } from '../startup/linux-runtime/linux-secret-service-probe'
import { readLinuxBackend } from './electron-secret-store'
import {
  markSecretProtectionReportSkipped,
  reportSecretProtectionGap
} from './secret-protection-report'

/** Defer diagnostic keyring probes: locked Linux keyrings can block startup for 76s (STA-5765). */

// GPU failures can prevent ready-to-show; bound the diagnostic deferral.
const REPORT_FALLBACK_MS = 15_000

export function scheduleSecretProtectionGapReport({
  deferUntilFirstWindow,
  skipInDevelopment = false,
  ...options
}: {
  dataFile: string
  force?: boolean
  log?: (message: string) => void
  /** Serve probes inline before readiness so a blocking keyring cannot stall paired clients. */
  deferUntilFirstWindow: boolean
  /** Development profiles are disposable/isolated and must not trigger OS keychain UI. */
  skipInDevelopment?: boolean
}): void {
  if (skipInDevelopment && !options.force) {
    return
  }
  const reportFailure = (error: unknown): void => {
    try {
      ;(options.log ?? console.warn)(
        `[secrets] could not run the deferred protection report: ${String(error)}`
      )
    } catch {
      // Diagnostics must survive a throwing log sink.
    }
  }
  // The headless browser cannot answer a GNOME unlock prompt.
  if (
    !options.force &&
    isBrowserEngineSidecarLaunch() &&
    readLinuxBackend() === 'gnome_libsecret'
  ) {
    void markSecretProtectionReportSkipped(options).catch(reportFailure)
    return
  }

  const report = async (): Promise<void> => {
    if (
      deferUntilFirstWindow &&
      readLinuxBackend() === 'gnome_libsecret' &&
      (await probeSecretServiceCollectionAsync()) !== 'unlocked'
    ) {
      await markSecretProtectionReportSkipped(options)
      return
    }
    await reportSecretProtectionGap(options)
  }

  if (deferUntilFirstWindow) {
    runAfterFirstWindowShown(() => void report().catch(reportFailure), REPORT_FALLBACK_MS)
  } else {
    void report().catch(reportFailure)
  }
}
