// Preserve severed AppImage daemon identity for the notice and guarded restart.
import type {
  SeveredDaemonIncarnation,
  SeveredDaemonRestartResult,
  SeveredDaemonStatus
} from '#shared/rpc-contract/terminal/terminal-daemon-rpc-results'
import type { DaemonHostImageInspection } from '../../executable-host/linux/daemon-host-image'

export type { SeveredDaemonIncarnation, SeveredDaemonRestartResult, SeveredDaemonStatus }

/** Supplied by the desktop daemon provider; hosts without one (orcad) report nothing severed. */
export type SeveredDaemonController = {
  countLiveSessions(): Promise<number | null>
  restart(expected: SeveredDaemonIncarnation): Promise<SeveredDaemonRestartResult>
}

let severedDaemon: SeveredDaemonIncarnation | null = null
let controller: SeveredDaemonController | null = null

export function installSeveredDaemonController(next: SeveredDaemonController): void {
  controller = next
}

export async function readSeveredDaemonStatus(): Promise<SeveredDaemonStatus | null> {
  const severed = severedDaemon
  if (!severed || !controller) {
    return null
  }
  return { ...severed, liveSessionCount: await controller.countLiveSessions() }
}

export async function restartSeveredDaemon(
  expected: SeveredDaemonIncarnation
): Promise<SeveredDaemonRestartResult> {
  const severed = severedDaemon
  if (!severed || !controller) {
    return { status: 'refused', reason: 'not-severed' }
  }
  if (!isSameIncarnation(severed, expected)) {
    return { status: 'refused', reason: 'replaced' }
  }
  return controller.restart(expected)
}

export function parseSeveredDaemonIncarnation(args: unknown): SeveredDaemonIncarnation | null {
  if (
    typeof args !== 'object' ||
    args === null ||
    !('pid' in args) ||
    !('linuxStartTicks' in args) ||
    !('bootId' in args)
  ) {
    return null
  }
  const { pid, linuxStartTicks, bootId } = args
  return typeof pid === 'number' &&
    Number.isSafeInteger(pid) &&
    pid > 0 &&
    typeof linuxStartTicks === 'string' &&
    typeof bootId === 'string'
    ? { pid, linuxStartTicks, bootId }
    : null
}

export function isSameIncarnation(
  left: SeveredDaemonIncarnation,
  right: SeveredDaemonIncarnation
): boolean {
  return (
    left.pid === right.pid &&
    left.linuxStartTicks === right.linuxStartTicks &&
    left.bootId === right.bootId
  )
}

export function noteSeveredDaemon(inspection: DaemonHostImageInspection): void {
  if (
    inspection.verdict !== 'severed' ||
    inspection.pid === null ||
    !inspection.linuxStartTicks ||
    !inspection.bootId
  ) {
    return
  }
  severedDaemon = {
    pid: inspection.pid,
    linuxStartTicks: inspection.linuxStartTicks,
    bootId: inspection.bootId
  }
}

export function clearSeveredDaemon(): void {
  severedDaemon = null
}

export function getSeveredDaemon(): SeveredDaemonIncarnation | null {
  return severedDaemon
}
