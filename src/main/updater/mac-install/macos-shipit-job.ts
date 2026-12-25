import { runProcess } from '@orca/process-host'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'

const launchctl = (args: string[]) =>
  runProcess({
    program: '/bin/launchctl',
    args,
    timeoutMs: 3_000,
    maxOutputBytes: 1024 * 1024
  })

/** `launchctl print-disabled` prints a disabled job as `=> disabled`, or `=> true` on older macOS. */
export function isShipItJobDisabled(listing: string, bundleId: string): boolean {
  return listing.split('\n').some((line) => {
    const [label, state] = line.split('=>').map((part) => part.trim())
    return label === `"${bundleId}.ShipIt"` && (state === 'disabled' || state === 'true')
  })
}

/** launchd refuses to start ShipIt (CFErrorDomainLaunchd error 9) while its job is disabled. */
export async function enableShipItJob(bundleId: string): Promise<void> {
  try {
    const domain = `user/${process.getuid?.()}`
    if (!isShipItJobDisabled((await launchctl(['print-disabled', domain])).stdout, bundleId)) {
      return
    }
    const { code } = await launchctl(['enable', `${domain}/${bundleId}.ShipIt`])
    recordUpdaterLifecycle('macos_shipit_job_enabled', { code })
  } catch (error) {
    recordUpdaterLifecycle(
      'macos_shipit_job_check_failed',
      { errorType: error instanceof Error ? error.name : typeof error },
      { level: 'warn', message: 'Could not check whether the macOS update installer is disabled' }
    )
  }
}
