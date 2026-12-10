import { runProcess } from '@orca/process-host'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { macDaemonJobLabel } from './macos-daemon-job-label'

export type RetiredMacDaemonJob = {
  service: string
  protocolVersion: number
  pid: number
  launchNonce: string
  socketPath: string
  pidPath: string
}

async function launchctl(args: string[]): Promise<string | null> {
  const result = await runProcess({
    program: '/bin/launchctl',
    args,
    timeoutMs: 3_000,
    maxOutputBytes: 128 * 1024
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
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    throw new Error('Could not inspect macOS terminal services for restart recovery')
  }
  return result.stdout
}

/** Reads only exact profile labels; newer protocols remain owned by their newer app. */
export async function listMacDaemonJobVersions(userDataPath: string): Promise<number[]> {
  const prefix = macDaemonJobLabel(userDataPath, 0).slice(0, -1)
  const versions = new Set<number>()
  for (const line of (await launchctl(['list']))?.split('\n') ?? []) {
    const label = line.trim().split(/\s+/)[2]
    if (!label?.startsWith(prefix)) {
      continue
    }
    const suffix = label.slice(prefix.length)
    const version = Number(suffix)
    if (/^[1-9]\d*$/.test(suffix) && Number.isSafeInteger(version) && version <= PROTOCOL_VERSION) {
      versions.add(version)
    }
  }
  if (versions.size > 32) {
    throw new Error('Too many macOS terminal services to recover safely')
  }
  return [...versions]
}

/** Lists profile-scoped Rust launchd labels (`<prefix><ver>.rust` and `<prefix><ver>.rust.<nonce>`). */
export async function listMacRustDaemonJobLabels(userDataPath: string): Promise<string[]> {
  return listMacSuffixedDaemonJobLabels(userDataPath, /^([1-9]\d*)\.rust(?:\.[a-zA-Z0-9]{1,16})?$/)
}

/** Lists profile-scoped relay launchd labels (`<prefix><ver>.relay`). */
export async function listMacRelayDaemonJobLabels(userDataPath: string): Promise<string[]> {
  return listMacSuffixedDaemonJobLabels(userDataPath, /^([1-9]\d*)\.relay$/)
}

async function listMacSuffixedDaemonJobLabels(
  userDataPath: string,
  suffixPattern: RegExp
): Promise<string[]> {
  const prefix = macDaemonJobLabel(userDataPath, 0).slice(0, -1)
  const labels = new Set<string>()
  for (const line of (await launchctl(['list']))?.split('\n') ?? []) {
    const label = line.trim().split(/\s+/)[2]
    if (!label?.startsWith(prefix)) {
      continue
    }
    const suffix = label.slice(prefix.length)
    const match = suffixPattern.exec(suffix)
    if (!match) {
      continue
    }
    const version = Number(match[1])
    if (Number.isSafeInteger(version) && version <= PROTOCOL_VERSION) {
      labels.add(label)
    }
  }
  return [...labels]
}

/** Validate endpoint identity from structured launchctl arguments rather than lossy argv text. */
export async function readMacDaemonRecoveryJob(
  userDataPath: string,
  runtimeDir: string,
  protocolVersion: number
): Promise<RetiredMacDaemonJob | null> {
  if (
    !Number.isSafeInteger(protocolVersion) ||
    protocolVersion < 1 ||
    protocolVersion > PROTOCOL_VERSION
  ) {
    return null
  }
  const service = `gui/${process.getuid?.()}/${macDaemonJobLabel(userDataPath, protocolVersion)}`
  const output = await launchctl(['print', service])
  if (!output || !/^\tstate = running$/m.test(output)) {
    return null
  }
  const pid = Number(/^\tpid = (\d+)$/m.exec(output)?.[1])
  const block = /^\targuments = \{\n((?:\t\t[^\n]*\n)+)\t\}$/m.exec(output)?.[1]
  const args =
    block
      ?.split('\n')
      .filter(Boolean)
      .map((line) => line.slice(2)) ?? []
  const argument = (flag: string): string | undefined =>
    args.filter((value) => value === flag).length === 1 ? args[args.indexOf(flag) + 1] : undefined
  const socketPath = getDaemonSocketPath(runtimeDir, protocolVersion)
  const pidPath = getDaemonPidPath(runtimeDir, protocolVersion)
  const launchNonce = argument('--launch-nonce')
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 1 ||
    !launchNonce ||
    launchNonce.startsWith('--') ||
    !args.includes('--login-session-watch') ||
    argument('--socket') !== socketPath ||
    argument('--token') !== getDaemonTokenPath(runtimeDir, protocolVersion) ||
    argument('--pid-record') !== pidPath
  ) {
    return null
  }
  return { service, protocolVersion, pid, launchNonce, socketPath, pidPath }
}
