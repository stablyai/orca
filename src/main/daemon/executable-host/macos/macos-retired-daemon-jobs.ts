import { join } from 'node:path'
import { PassThrough, type Readable } from 'node:stream'
import { runProcess, spawnProcess } from '@orca/process-host'
import {
  mapWithConcurrency,
  mapWithConcurrencyUntilFailure
} from '#shared/concurrency/map-with-concurrency'
import { SearchSubprocessLineAccumulator } from '#shared/process-streams/search-subprocess-lines'
import { resolveDaemonUnixSocketPath } from '../../endpoint/publication/daemon-unix-socket-path'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import {
  isMacPrimaryStandbySlot,
  macDaemonJobLabel,
  type MacPrimarySlot
} from './macos-daemon-job-label'
import {
  parseMacDaemonJobArguments,
  readMacDaemonStartupJobState,
  releaseMacDaemonJob
} from './macos-daemon-job-state'

const MAC_JOB_EXIT_WAIT_MS = 5_000
const MAC_JOB_CHECK_CONCURRENCY = 4

export type RetiredMacDaemonJob = {
  service: string
  protocolVersion: number
  labelSuffix?: string
  pid: number
  launchNonce: string
  socketPath: string
  pidPath: string
  canonicalSocketPath: string
  canonicalTokenPath: string
  canonicalPidPath: string
}

// Only the current profile's rows should count against runProcess's capture limit.
function profileJobRows(stdout: Readable, prefix: string): Readable {
  const matches = new PassThrough()
  // A PID, status and exact Orca label fit in a fraction of this, even with a role suffix.
  const lines = new SearchSubprocessLineAccumulator(4096, 'discard')
  const keep = (line: string): void => {
    if (line.trimStart().split(/\s+/, 3)[2]?.startsWith(prefix)) {
      matches.write(`${line}\n`)
    }
  }
  stdout.on('data', (chunk: Buffer) => lines.push(chunk, keep))
  stdout.once('error', () => matches.destroy())
  stdout.once('end', () => {
    const last = lines.finish()
    if (last) {
      keep(last)
    }
    matches.end()
  })
  return matches
}

async function launchctl(args: string[], prefix?: string): Promise<string | null> {
  let listing: Readable | undefined
  const result = await runProcess({
    program: '/bin/launchctl',
    args,
    timeoutMs: 3_000,
    maxOutputBytes: 128 * 1024,
    launch: prefix
      ? (spec) => {
          const child = spawnProcess({ ...spec, stdio: 'pipe' })
          listing = child.stdout
          child.stdout = profileJobRows(listing, prefix)
          return { child, withdrawPendingLaunch: () => {} }
        }
      : undefined
  })
  if (
    args[0] === 'print' &&
    result.code === 113 &&
    !result.timedOut &&
    !result.outputTruncated &&
    result.stderr.includes('Could not find service') &&
    !/Operation not permitted|Permission denied/i.test(result.stderr)
  ) {
    return null
  }
  if (
    result.code !== 0 ||
    result.timedOut ||
    result.outputTruncated ||
    (listing && !listing.readableEnded)
  ) {
    throw new Error('Could not inspect macOS terminal services for restart recovery')
  }
  return result.stdout
}

export type MacDaemonJobListing = {
  service: string
  protocol: number
  suffix?: string
  pid: number | null
}

const isKnownJobSuffix = (suffix: string | undefined): boolean =>
  suffix === undefined ||
  isMacPrimaryStandbySlot(suffix) ||
  /^(?:relay(?:-ho)?|rust(?:\.[a-zA-Z0-9]{1,16})?)$/.test(suffix)

/** One launchd snapshot, limited to this profile's exact service labels. */
async function readMacDaemonJobs(userDataPath: string): Promise<MacDaemonJobListing[]> {
  const prefix = macDaemonJobLabel(userDataPath, 0).slice(0, -1)
  const jobs: MacDaemonJobListing[] = []
  for (const line of (await launchctl(['list'], prefix))?.split('\n') ?? []) {
    const [rawPid, , label] = line.trim().split(/\s+/)
    if (!label?.startsWith(prefix)) {
      continue
    }
    const match = /^([1-9]\d*)(?:\.([a-zA-Z0-9.-]{1,32}))?$/.exec(label.slice(prefix.length))
    const protocol = Number(match?.[1])
    if (
      !match ||
      !isKnownJobSuffix(match[2]) ||
      !Number.isSafeInteger(protocol) ||
      protocol > PROTOCOL_VERSION
    ) {
      continue
    }
    const pid = rawPid === '-' ? null : Number(rawPid)
    if (pid !== null && (!Number.isSafeInteger(pid) || pid <= 1)) {
      throw new Error('Could not verify the macOS terminal service PID')
    }
    jobs.push({ service: `gui/${process.getuid?.()}/${label}`, protocol, suffix: match[2], pid })
  }
  return jobs.sort((a, b) => a.service.localeCompare(b.service))
}

function limitRunningJobs<T extends MacDaemonJobListing>(jobs: T[]): T[] {
  if (jobs.filter((job) => job.pid !== null).length > 32) {
    throw new Error('Too many macOS terminal services to recover safely')
  }
  return jobs
}

export async function listRunningMacPrimaryJobs(userDataPath: string) {
  const jobs = await readMacDaemonJobs(userDataPath)
  return limitRunningJobs(
    jobs.filter(
      (job): job is MacDaemonJobListing & { pid: number; suffix: MacPrimarySlot } =>
        job.pid !== null && (job.suffix === undefined || isMacPrimaryStandbySlot(job.suffix))
    )
  )
}

/** Leave live and inconclusive entries for the uninstall approval check. */
export async function listMacDaemonJobsForUninstall(userDataPath: string) {
  const jobs = limitRunningJobs(await readMacDaemonJobs(userDataPath))
  const stopped = await mapWithConcurrency(jobs, MAC_JOB_CHECK_CONCURRENCY, async (job) => {
    if (job.pid !== null) {
      return false
    }
    const state = await readMacDaemonStartupJobState(job.service)
    return state === 'missing' || state === 'stopped'
  })
  return jobs.filter((_, index) => !stopped[index])
}

// KeepAlive is off. Only a stopped or persistently never-run job may be booted out.
export async function bootOutMacDaemonJobs(userDataPath: string): Promise<void> {
  const jobs = limitRunningJobs(await readMacDaemonJobs(userDataPath))
  await mapWithConcurrencyUntilFailure(jobs, MAC_JOB_CHECK_CONCURRENCY, async (job) => {
    if (!(await releaseMacDaemonJob(job.service, Date.now() + MAC_JOB_EXIT_WAIT_MS))) {
      throw new Error('Could not release the macOS terminal service.')
    }
  })
}

/** Validate endpoint identity from structured launchctl arguments rather than lossy argv text. */
export async function readMacDaemonRecoveryJob(
  userDataPath: string,
  runtimeDir: string,
  protocolVersion: number,
  labelSuffix?: string
): Promise<RetiredMacDaemonJob | null> {
  if (
    !Number.isSafeInteger(protocolVersion) ||
    protocolVersion < 1 ||
    protocolVersion > PROTOCOL_VERSION
  ) {
    return null
  }
  const service = `gui/${process.getuid?.()}/${macDaemonJobLabel(userDataPath, protocolVersion, labelSuffix)}`
  const output = await launchctl(['print', service])
  if (!output || !/^\tstate = running$/m.test(output)) {
    return null
  }
  const pid = Number(/^\tpid = (\d+)$/m.exec(output)?.[1])
  const args = parseMacDaemonJobArguments(output)
  const argument = (flag: string): string | undefined =>
    args.filter((value) => value === flag).length === 1 ? args[args.indexOf(flag) + 1] : undefined
  const canonicalSocketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const canonicalTokenPath = getDaemonTokenPath(runtimeDir, protocolVersion)
  const canonicalPidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const launchNonce = argument('--launch-nonce')
  const argSocket = argument('--socket')
  const argToken = argument('--token')
  const argPid = argument('--pid-record')
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    !launchNonce ||
    launchNonce.startsWith('--') ||
    !args.includes('--login-session-watch') ||
    !argSocket ||
    !argToken ||
    !argPid
  ) {
    return null
  }
  const matchesCanonical =
    argSocket === canonicalSocketPath &&
    argToken === canonicalTokenPath &&
    argPid === canonicalPidPath
  const stagingMatch = /\.ho-([0-9a-f]{8})\.tok$/.exec(argToken)
  const stagingId = stagingMatch?.[1]
  const matchesStaging =
    stagingId !== undefined &&
    argToken === join(runtimeDir, `.ho-${stagingId}.tok`) &&
    argPid === join(runtimeDir, `.ho-${stagingId}.pid`) &&
    argSocket === resolveDaemonUnixSocketPath(runtimeDir, `.ho-${stagingId}.sock`)
  if (!matchesCanonical && !matchesStaging) {
    return null
  }
  return {
    service,
    protocolVersion,
    ...(labelSuffix ? { labelSuffix } : {}),
    pid,
    launchNonce,
    socketPath: argSocket,
    pidPath: argPid,
    canonicalSocketPath,
    canonicalTokenPath,
    canonicalPidPath
  }
}
