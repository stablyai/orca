import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { open, rename, rm, writeFile } from 'node:fs/promises'
import { readFileSync, writeFileSync } from 'node:fs'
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

function parseState(raw: string): ReportState | null {
  const value: unknown = JSON.parse(raw)
  if (!value || typeof value !== 'object' || !('lastReportedGap' in value)) {
    return null
  }
  return {
    lastReportedGap: typeof value.lastReportedGap === 'string' ? value.lastReportedGap : null,
    skipped: 'skipped' in value && value.skipped === true
  }
}

function readState(path: string): ReportState | null {
  try {
    return parseState(readFileSync(path, 'utf-8'))
  } catch {
    // Missing or corrupt: treat as never reported and report again.
    return null
  }
}

// Preserve an unresolved warning so the next assessment can repeat it or confirm recovery.
export async function markSecretProtectionReportSkipped({
  dataFile,
  log
}: ReportOptions): Promise<void> {
  const path = stateFile(dataFile)
  try {
    const file = await open(path, 'r')
    try {
      const { buffer, bytesRead } = await file.read({ buffer: Buffer.alloc(4096) })
      const previous = parseState(buffer.toString('utf-8', 0, bytesRead))
      if (previous?.lastReportedGap && !previous.skipped) {
        const temp = `${path}.${randomUUID()}.tmp`
        try {
          await writeFile(temp, JSON.stringify({ ...previous, skipped: true }), {
            flag: 'wx',
            mode: 0o600
          })
          await rename(temp, path)
        } catch (error) {
          await rm(temp, { force: true }).catch(() => {})
          throw error
        }
      }
    } finally {
      await file.close()
    }
  } catch (error) {
    if (!(
      error instanceof SyntaxError ||
      (error instanceof Error && 'code' in error && error.code === 'ENOENT')
    )) {
      ;(log ?? console.warn)(
        `[secrets] could not mark the skipped protection report: ${String(error)}`
      )
    }
  }
}

export function reportSecretProtectionGap(options: ReportOptions): string | null {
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
  const previous = readState(path)
  const changed = previous === null || previous.skipped || previous.lastReportedGap !== gap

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
      writeFileSync(path, JSON.stringify({ lastReportedGap: gap }), 'utf-8')
    } catch (error) {
      // Re-reporting next launch is preferable to failing startup.
      log(`[secrets] could not persist the protection report state: ${String(error)}`)
    }
  }
  return gap
}
