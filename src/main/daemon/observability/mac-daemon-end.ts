/** What launchd still says about how the previous terminal daemon ended. Telemetry only. */
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { classifyDaemonAppVersionMatch } from '#shared/telemetry/daemon-adoption-telemetry'
import { trackHelperEndFoundAtStart } from '../../bun-runtime/bun-aot-helper-session-health'
import type { ParsedDaemonPid } from '../endpoint/identity/daemon-pid-file-parse'
import type { ReleasedMacDaemonJob } from '../executable-host/macos/macos-daemon-job-state'

type MacDaemonEnd = {
  job: 'stopped' | 'missing' | 'unread'
  code?: number
  signal?: string
}

const MAX_KNOWN_ENDS = 16
const endByNonce = new Map<string, MacDaemonEnd>()
const foundNonces = new Set<string>()

export const macDaemonEnd = (launchNonce: string): MacDaemonEnd =>
  endByNonce.get(launchNonce) ?? { job: 'unread' }

function readEnd(owner: ParsedDaemonPid, job: ReleasedMacDaemonJob | undefined): MacDaemonEnd {
  if (job?.state === 'stopped' && job.launchNonce === owner.launchNonce) {
    const { code, signal } = job
    return code === undefined && signal === undefined
      ? { job: 'unread' }
      : { job: 'stopped', code, signal }
  }
  // A daemon that took over from another may hold the other launchd slot, which this launch didn't look at.
  return { job: job?.state === 'missing' && !owner.launchSocketPath ? 'missing' : 'unread' }
}

const logEnd = (found: 'live' | 'next_start', { job, code, signal }: MacDaemonEnd): void =>
  console.warn(
    `[daemon] The last macOS terminal service ended found=${found} job=${job} code=${code ?? 'none'} signal=${signal ?? 'none'}`
  )

/**
 * `owner` is the last daemon the pid record names. Every later daemon replaces that record, so later
 * app starts don't find the same end again; `foundNonces` covers a launch that failed before that.
 */
export function noteMacDaemonEnd(
  owner: ParsedDaemonPid | null,
  job: ReleasedMacDaemonJob | undefined,
  how: { leftBunRun: boolean; killedByApp: boolean },
  isKnownToSession: (launchNonce: string) => boolean
): void {
  if (process.platform !== 'darwin' || !owner?.launchNonce || how.killedByApp) {
    return
  }
  try {
    const end = readEnd(owner, job)
    if (isKnownToSession(owner.launchNonce)) {
      // A launch that failed may have released the job already, so the next one finds less.
      if (endByNonce.get(owner.launchNonce)?.job === 'stopped') {
        return
      }
      logEnd('live', end)
      // Its `exited` row follows once the replacement is connected.
      endByNonce.set(owner.launchNonce, end)
      if (endByNonce.size > MAX_KNOWN_ENDS) {
        endByNonce.delete(endByNonce.keys().next().value ?? '')
      }
      return
    }
    const endedBadly = end.signal !== undefined || (end.code ?? 0) !== 0
    if (foundNonces.has(owner.launchNonce)) {
      return
    }
    if (end.job === 'stopped' ? endedBadly : how.leftBunRun) {
      foundNonces.add(owner.launchNonce)
      logEnd('next_start', end)
      trackHelperEndFoundAtStart(
        {
          child_role: 'daemon',
          daemon_kind: 'terminal',
          ...(how.leftBunRun || job?.isBun
            ? { runtime_mode: 'bun_aot', daemon_build: 'jit' }
            : { runtime_mode: 'electron_node' })
        },
        end,
        classifyDaemonAppVersionMatch(owner.appVersion, getAppEnvironment().getVersion())
      )
    }
  } catch {
    // Telemetry must never fail a daemon start.
  }
}
