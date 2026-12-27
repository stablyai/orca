import { readFileSync, readdirSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { ProcessLivenessVerdict } from '../../endpoint/identity/daemon-incarnation-evidence-types'
import { parseDaemonPidFile } from '../../endpoint/identity/daemon-pid-file-parse'
import { quarantineCorruptDaemonPidRecord } from '../../endpoint/identity/daemon-pid-record-quarantine'
import {
  inspectProcessLiveness,
  mergeProcessLivenessVerdict
} from '../../endpoint/identity/daemon-process-inspection'

export type PinnedDaemonVersionsEvidence =
  | { status: 'complete'; versionLiveness: ReadonlyMap<string, ProcessLivenessVerdict> }
  | { status: 'unverifiable'; reason: string }

import { TERMINAL_HOST_PID_FILE_RE } from '../../../pty/rust-pty-host/rust-pty-host-pid-files'

function extractRelocatedHostVersion(binaryPath: string): string | null {
  return (
    /[\\/]daemon-host-profiles[\\/][^\\/]+[\\/]([^\\/]+)[\\/]/i.exec(binaryPath)?.[1] ??
    /[\\/]daemon-host[\\/]([^\\/]+)[\\/]/i.exec(binaryPath)?.[1] ??
    null
  )
}

function parseTerminalHostPin(raw: string): { pid: number; version: string | null } | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('pid' in parsed) ||
      typeof parsed.pid !== 'number' ||
      !Number.isSafeInteger(parsed.pid) ||
      parsed.pid <= 0
    ) {
      return null
    }
    const binaryPath =
      'binaryPath' in parsed && typeof parsed.binaryPath === 'string' ? parsed.binaryPath : ''
    return { pid: parsed.pid, version: extractRelocatedHostVersion(binaryPath) }
  } catch {
    return null
  }
}

/** Pin versions conservatively by PID liveness; unreadable records veto pruning. */
export function collectPinnedDaemonVersions(runtimeDir: string): PinnedDaemonVersionsEvidence {
  const versionLiveness = new Map<string, ProcessLivenessVerdict>()
  let entries
  try {
    entries = readdirSync(runtimeDir, { withFileTypes: true })
  } catch {
    return { status: 'unverifiable', reason: 'the daemon runtime directory could not be read' }
  }
  for (const entry of entries) {
    if (!entry.isFile()) {
      continue
    }
    const isHostPin = TERMINAL_HOST_PID_FILE_RE.test(entry.name)
    if (!isHostPin && !/^daemon-v\d+\.pid$/.test(entry.name)) {
      continue
    }
    let contents: string
    try {
      contents = readFileSync(join(runtimeDir, entry.name), 'utf8')
    } catch {
      // Read failures veto this prune; retry from the record on the next launch.
      return {
        status: 'unverifiable',
        reason: isHostPin
          ? `the terminal host pid file could not be read: ${entry.name}`
          : `the daemon pid file could not be read: ${entry.name}`
      }
    }
    if (isHostPin) {
      const hostPin = parseTerminalHostPin(contents)
      if (!hostPin) {
        return {
          status: 'unverifiable',
          reason: `the terminal host pid file is unreadable: ${entry.name}`
        }
      }
      if (hostPin.version !== null) {
        const verdict = inspectProcessLiveness(hostPin.pid)
        versionLiveness.set(
          hostPin.version,
          mergeProcessLivenessVerdict(versionLiveness.get(hostPin.version), verdict)
        )
      }
      continue
    }
    const parsed = parseDaemonPidFile(contents)
    // Records are empty during publication; a torn record must veto pruning instead of appearing legacy.
    if (!parsed || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
      return {
        status: 'unverifiable',
        reason: quarantineCorruptDaemonPidRecord(runtimeDir, entry.name, contents)
      }
    }
    // Pre-relocation daemons run from the install directory and pin no relocated host.
    if (parsed.appVersion === null) {
      continue
    }
    const verdict = inspectProcessLiveness(parsed.pid)
    versionLiveness.set(
      parsed.appVersion,
      mergeProcessLivenessVerdict(versionLiveness.get(parsed.appVersion), verdict)
    )
  }
  return { status: 'complete', versionLiveness }
}

/** Removal-time re-check: same verdicts read off the event loop; corrupt records veto without quarantine. */
export async function recheckPinnedDaemonVersions(
  runtimeDir: string
): Promise<PinnedDaemonVersionsEvidence> {
  const versionLiveness = new Map<string, ProcessLivenessVerdict>()
  let allNames
  try {
    allNames = await readdir(runtimeDir)
  } catch {
    return { status: 'unverifiable', reason: 'the daemon runtime directory could not be read' }
  }
  for (const name of allNames.filter((n) => TERMINAL_HOST_PID_FILE_RE.test(n))) {
    const hostPin = parseTerminalHostPin(
      await readFile(join(runtimeDir, name), 'utf8').catch(() => '')
    )
    if (!hostPin) {
      return {
        status: 'unverifiable',
        reason: `the terminal host pid file is unreadable: ${name}`
      }
    }
    if (hostPin.version !== null) {
      versionLiveness.set(
        hostPin.version,
        mergeProcessLivenessVerdict(
          versionLiveness.get(hostPin.version),
          inspectProcessLiveness(hostPin.pid)
        )
      )
    }
  }
  for (const name of allNames.filter((n) => /^daemon-v\d+\.pid$/.test(n))) {
    const parsed = parseDaemonPidFile(
      await readFile(join(runtimeDir, name), 'utf8').catch(() => '')
    )
    if (!parsed || !Number.isInteger(parsed.pid) || parsed.pid <= 0) {
      return { status: 'unverifiable', reason: `the daemon pid file is unreadable: ${name}` }
    }
    if (parsed.appVersion !== null) {
      versionLiveness.set(
        parsed.appVersion,
        mergeProcessLivenessVerdict(
          versionLiveness.get(parsed.appVersion),
          inspectProcessLiveness(parsed.pid)
        )
      )
    }
  }
  return { status: 'complete', versionLiveness }
}
