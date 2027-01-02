import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { uptime } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { runProcess } from '@orca/process-host'
import {
  resolveDesktopBunAotRuntimePath,
  setBunAotHelpersHeld,
  setProvenBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '#shared/timers/unref-timer'
import {
  pickAllowedEnv,
  RUNTIME_ENV_ALLOWLIST
} from '../ai-vault/scan-service/session-scanner-service-env'

const SCAN_DELAY_MS = 15_000
const SCAN_TIMEOUT_MS = 30_000
// Clock corrections move the computed boot time slightly.
const SAME_BOOT_TOLERANCE_MS = 60_000

function scanMarkerPath(userDataPath: string): string {
  return join(userDataPath, 'runtime', 'bun-aot-first-run-scan.json')
}

function bootedAtMs(): number {
  return Date.now() - uptime() * 1000
}

export async function describeBinary(binaryPath: string): Promise<string> {
  const info = await stat(binaryPath)
  return [binaryPath, info.dev, info.ino, info.size, info.mtimeMs].join('\0')
}

/** True until this exact file has run once since the computer started. */
async function isFirstRunScanPending(
  userDataPath: string,
  binaryPath: string,
  bootedAt = bootedAtMs()
): Promise<boolean> {
  try {
    const [raw, binary] = await Promise.all([
      readFile(scanMarkerPath(userDataPath), 'utf8'),
      describeBinary(binaryPath)
    ])
    const saved: unknown = JSON.parse(raw)
    return !(
      typeof saved === 'object' &&
      saved !== null &&
      'binary' in saved &&
      saved.binary === binary &&
      'bootedAt' in saved &&
      typeof saved.bootedAt === 'number' &&
      Math.abs(saved.bootedAt - bootedAt) < SAME_BOOT_TOLERANCE_MS
    )
  } catch {
    return true
  }
}

async function recordFirstRunScan(
  userDataPath: string,
  binary: string,
  bootedAt = bootedAtMs()
): Promise<void> {
  const markerPath = scanMarkerPath(userDataPath)
  await mkdir(dirname(markerPath), { recursive: true })
  await writeFile(markerPath, JSON.stringify({ binary, bootedAt }))
}

/**
 * macOS scans the whole binary on its first run after an update or restart, for over half a second.
 * Helpers start on Electron until a background run has taken that wait.
 */
export async function holdBunAotHelpersForFirstRunScan(
  userDataPath: string,
  binaryPath: string
): Promise<void> {
  if (process.platform !== 'darwin' || !(await isFirstRunScanPending(userDataPath, binaryPath))) {
    return
  }
  setBunAotHelpersHeld(true)
  const scan = async (): Promise<void> => {
    // The kill switch, an opt-out or repeated failures may have withdrawn Bun since startup.
    if (resolveDesktopBunAotRuntimePath() !== binaryPath) {
      return
    }
    // Described before the run, so a file swapped in meanwhile still counts as unscanned.
    const binary = await describeBinary(binaryPath)
    const result = await runProcess({
      program: binaryPath,
      args: ['--version'],
      timeoutMs: SCAN_TIMEOUT_MS,
      maxOutputBytes: 8192,
      env: pickAllowedEnv(RUNTIME_ENV_ALLOWLIST, process.env, process.platform)
    })
    if (result.code === 0) {
      setProvenBunAotRuntimePath(binaryPath)
      await recordFirstRunScan(userDataPath, binary)
    }
  }
  const timer = setTimeout(() => {
    void scan()
      .catch(() => {})
      // A runtime that cannot start must still reach the helpers' own failure handling.
      .finally(() => setBunAotHelpersHeld(false))
  }, SCAN_DELAY_MS)
  unrefTimer(timer)
}
