import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { track } from '../../telemetry/client'
import { getMacDaemonBundleRoot } from '../executable-host/macos/macos-daemon-bundle'
import type { MacDaemonForkReason } from '../executable-host/macos/macos-daemon-fork-reason'
import type { MacDaemonStartTrace } from '../executable-host/macos/macos-daemon-launch-job'

type MacDaemonStart = {
  userDataPath: string
  outcome: EventProps<'mac_daemon_start'>['outcome']
  reason?: MacDaemonForkReason
  trace: MacDaemonStartTrace
  durationMs: number
}

/** Undefined when no start was recorded yet: a new install, or an update from a build without this record. */
async function noteStartVersion(userDataPath: string): Promise<boolean | undefined> {
  const root = getMacDaemonBundleRoot(userDataPath)
  const path = join(root, 'last-start-version')
  const version = getAppEnvironment().getVersion()
  const last = await readFile(path, 'utf8').catch(() => null)
  if (last !== version) {
    await mkdir(root, { recursive: true, mode: 0o700 })
    await writeFile(path, version, { mode: 0o600 })
  }
  return last === null ? undefined : last !== version
}

/** How a start of the terminal daemon ended. A start that throws is `daemon_start_failed` instead. */
export async function trackMacDaemonStart(start: MacDaemonStart): Promise<void> {
  // Development builds and serve mode never use launchd.
  if (process.platform !== 'darwin' || start.reason === 'not-eligible') {
    return
  }
  try {
    const firstAfterUpdate = await noteStartVersion(start.userDataPath).catch(() => undefined)
    track('mac_daemon_start', {
      outcome: start.outcome,
      ...(start.reason ? { reason: start.reason } : {}),
      runtime: start.trace.runtime,
      ...(start.trace.nodeCopy ? { node_copy: start.trace.nodeCopy } : {}),
      ...(firstAfterUpdate === undefined ? {} : { first_after_update: firstAfterUpdate }),
      duration_ms: Math.round(start.durationMs)
    })
  } catch {
    // Telemetry is best-effort; a dropped event must not fail a daemon start.
  }
}
