import { hash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { getSecretStore } from '../../shared/secure-storage/secret-store'

/** Report protection gaps and recovery only on change; repeated startup warnings would obscure an unresolved keyring problem. */

type ReportOptions = {
  /** Profile data file; the report state lives beside it. */
  dataFile: string
  log?: (message: string) => void
  /** Escape hatch for support: re-report even if unchanged. */
  force?: boolean
}

type ReportState = { lastReportedGap: string | null; skipped?: boolean }

function stateFile(dataFile: string): string {
  return join(dirname(dataFile), 'orca-secret-protection.json')
}

// Older builds included the entire desktop environment string in the report.
const MAX_REPORT_BYTES = 1024 * 1024

function gapKey(gap: string | null): string | null {
  return gap && gap.length > 512 ? `sha256:${hash('sha256', gap)}` : gap
}

function parseState(raw: string): ReportState | null {
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || !('lastReportedGap' in value)) {
    return null
  }
  return {
    lastReportedGap:
      typeof value.lastReportedGap === 'string' ? gapKey(value.lastReportedGap) : null,
    skipped: 'skipped' in value && value.skipped === true
  }
}

async function readState(path: string): Promise<ReportState | null> {
  try {
    const file = await open(path, 'r')
    try {
      const { size } = await file.stat()
      if (size > MAX_REPORT_BYTES) {
        return null
      }
      const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(size) })
      return parseState(buffer.toString('utf-8', 0, bytesRead))
    } finally {
      await file.close()
    }
  } catch {
    // Missing or corrupt: treat as never reported and report again.
    return null
  }
}

async function writeState(path: string, state: ReportState): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600 })
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

// Preserve an unresolved warning so the next assessment can repeat it or confirm recovery.
export async function markSecretProtectionReportSkipped({
  dataFile,
  log
}: ReportOptions): Promise<void> {
  const path = stateFile(dataFile)
  const previous = await readState(path)
  if (previous?.lastReportedGap && !previous.skipped) {
    try {
      await writeState(path, { ...previous, skipped: true })
    } catch (error) {
      ;(log ?? console.warn)(
        `[secrets] could not mark the skipped protection report: ${String(error)}`
      )
    }
  }
}

export async function reportSecretProtectionGap(options: ReportOptions): Promise<string | null> {
  const log = options.log ?? ((message: string) => console.warn(message))
  let gap: string | null
  try {
    gap = getSecretStore().describeProtectionGap()
  } catch (error) {
    // Diagnostics must not preempt the useful error from the first real secret read.
    log(`[secrets] could not determine at-rest protection: ${String(error)}`)
    return null
  }

  const path = stateFile(options.dataFile)
  const previous = await readState(path)
  const lastReportedGap = gapKey(gap)
  const changed =
    previous === null || previous.skipped || previous.lastReportedGap !== lastReportedGap

  if (changed || options.force) {
    if (gap) {
      log(`[secrets] ${gap}`)
    } else if (previous?.lastReportedGap) {
      // Silence would leave the previous unprotected warning unresolved.
      log('[secrets] At-rest protection is now provided by the OS keyring.')
    }
  }

  if (changed) {
    try {
      await writeState(path, { lastReportedGap })
    } catch (error) {
      // Re-reporting next launch is preferable to failing startup.
      log(`[secrets] could not persist the protection report state: ${String(error)}`)
    }
  }
  return gap
}
