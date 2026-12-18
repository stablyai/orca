import { isWslHostOrcadProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'

/** WSL hosts hold a per-distro memory budget; a retire there costs the next scan ~1.5x on a big history. */
export const WSL_HOST_SESSION_SCANNER_IDLE_TIMEOUT_MS = 3 * 60_000

/** Non-WSL hosts keep the 5-minute default so active scans stay warm while idle hosts still retire. */
export function orcadSessionScannerIdleTimeoutMs(
  isWslHost: () => boolean = isWslHostOrcadProcess
): number | null {
  return isWslHost() ? WSL_HOST_SESSION_SCANNER_IDLE_TIMEOUT_MS : null
}

/** Loads the scanner spawn module only when this host overrides its idle timeout. */
export async function applyOrcadSessionScannerIdleTimeout(): Promise<void> {
  const timeoutMs = orcadSessionScannerIdleTimeoutMs()
  if (timeoutMs !== null) {
    const { setAiVaultServiceIdleTimeoutMs } =
      await import('../../ai-vault/scan-service/session-scanner-service-spawn')
    setAiVaultServiceIdleTimeoutMs(timeoutMs)
  }
}
