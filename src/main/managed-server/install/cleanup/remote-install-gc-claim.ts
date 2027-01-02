import { randomUUID } from 'node:crypto'
import { isRemoteTransportRefusal, type RemoteInstallTransport } from '../remote-install-transport'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { execHostCommand } from '../../../ssh/remote-exec/remote-host-exec'
import { isUnconfirmedSshCommandTermination } from '../../../ssh/remote-exec/remote-exec-command'
import {
  probeInstallLockExistsCommand,
  tryCreateInstallLockCommand
} from '../install-lock/remote-install-lock-commands'
import { stealInstallLock } from '../install-lock/remote-install-lock-steal'
import { removeRemoteTreeCommand } from '../../../ssh/remote-exec/ssh-remote-commands'
import { powerShellCommand } from '../../../ssh/remote-exec/ssh-remote-powershell'
import { quotePowerShellLiteral as powerShellLiteral } from '#shared/shell/launch/powershell-native-argument'
import {
  getRemoteHostPlatform,
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../../ssh/remote-host/ssh-remote-platform'

const DEFAULT_REMOTE_HOST = getRemoteHostPlatform('linux-x64')
const RELAY_GC_CLAIM_SUFFIX = '.gc-claim'
const RELAY_GC_OWNER_NAME = '.gc-owner'
// Ten minutes exceeds bounded rename/launch handoffs while permitting crashed-claim recovery.
const RELAY_GC_CLAIM_STALE_SECONDS = 10 * 60
// Matches the install lock's own wait-progress cadence.
const CLAIM_WAIT_REPORT_MS = 60_000

export function relayGcClaimPath(remoteRelayDir: string): string {
  return `${remoteRelayDir}${RELAY_GC_CLAIM_SUFFIX}`
}

export async function isRelayGcClaimed(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  signal?: AbortSignal
): Promise<boolean> {
  const claimPath = relayGcClaimPath(remoteRelayDir)
  const output = await execHostCommand(conn, host, probeInstallLockExistsCommand(host, claimPath), {
    signal
  })
  const markers = new Set(
    output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line === 'LOCKED' || line === 'OPEN')
  )
  if (markers.size !== 1) {
    throw new Error(`Inconclusive relay GC claim probe at ${claimPath}`)
  }
  return markers.has('LOCKED')
}

export async function tryAcquireRelayGcClaim(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  signal?: AbortSignal
): Promise<string | null> {
  const claimPath = relayGcClaimPath(remoteRelayDir)
  try {
    const created = await execHostCommand(
      conn,
      host,
      tryCreateInstallLockCommand(host, claimPath),
      { signal }
    )
    if (created.trim().endsWith('OK')) {
      return await writeRelayGcClaimOwner(conn, remoteRelayDir, host, signal)
    }
    const stolen = await stealInstallLock(conn, host, claimPath, RELAY_GC_CLAIM_STALE_SECONDS, {
      signal
    })
    if (!stolen.trim().endsWith('OK')) {
      return null
    }
    return await writeRelayGcClaimOwner(conn, remoteRelayDir, host, signal)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    signal?.throwIfAborted()
    return null
  }
}

async function writeRelayGcClaimOwner(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform,
  signal?: AbortSignal
): Promise<string | null> {
  const token = `${process.pid}-${Date.now()}-${randomUUID()}`
  const claimPath = relayGcClaimPath(remoteRelayDir)
  const ownerPath = joinRemotePath(host, claimPath, RELAY_GC_OWNER_NAME)
  const command = isWindowsRemoteHost(host)
    ? powerShellCommand(
        `Set-Content -LiteralPath ${powerShellLiteral(ownerPath)} -Value ${powerShellLiteral(token)} -NoNewline -ErrorAction Stop`
      )
    : `printf %s ${quotePosixShell(token)} > ${quotePosixShell(ownerPath)}`
  try {
    await execHostCommand(conn, host, command, { signal })
    return token
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    // A lost reply may hide a successful write; release only our token's generation.
    await releaseRelayGcClaim(conn, remoteRelayDir, token, host)
    return null
  }
}

export async function isRelayGcClaimOwned(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  token: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST
): Promise<boolean> {
  const ownerPath = joinRemotePath(host, relayGcClaimPath(remoteRelayDir), RELAY_GC_OWNER_NAME)
  const command = isWindowsRemoteHost(host)
    ? powerShellCommand(
        `if ((Get-Content -LiteralPath ${powerShellLiteral(ownerPath)} -Raw -ErrorAction SilentlyContinue) -ceq ${powerShellLiteral(token)}) { 'OWNED' } else { 'LOST' }`
      )
    : `test "$(cat ${quotePosixShell(ownerPath)} 2>/dev/null)" = ${quotePosixShell(token)} && echo OWNED || echo LOST`
  const output = await execHostCommand(conn, host, command).catch((error) => {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return 'LOST'
  })
  return output.trim() === 'OWNED'
}

type RelayGcClaimReleaseResult = 'released' | 'lost' | 'unknown'

async function releaseRelayGcClaim(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  token: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST
): Promise<RelayGcClaimReleaseResult> {
  const claimPath = relayGcClaimPath(remoteRelayDir)
  const ownerPath = joinRemotePath(host, claimPath, RELAY_GC_OWNER_NAME)
  const command = isWindowsRemoteHost(host)
    ? powerShellCommand(
        `$claim = ${powerShellLiteral(claimPath)}; ` +
          `if (-not (Test-Path -LiteralPath $claim)) { 'RELEASED' } ` +
          `elseif ((Get-Content -LiteralPath ${powerShellLiteral(ownerPath)} -Raw -ErrorAction SilentlyContinue) -cne ${powerShellLiteral(token)}) { 'LOST' } ` +
          'else { try { Remove-Item -LiteralPath $claim -Recurse -Force -ErrorAction Stop } catch {}; ' +
          "if (Test-Path -LiteralPath $claim) { 'UNKNOWN' } else { 'RELEASED' } }"
      )
    : [
        `if ! test -e ${quotePosixShell(claimPath)}; then echo RELEASED;`,
        `elif test "$(cat ${quotePosixShell(ownerPath)} 2>/dev/null)" != ${quotePosixShell(token)}; then echo LOST;`,
        `else ${removeRemoteTreeCommand(host, claimPath)} 2>/dev/null;`,
        `if test -e ${quotePosixShell(claimPath)}; then echo UNKNOWN; else echo RELEASED; fi; fi`
      ].join(' ')
  const output = await execHostCommand(conn, host, command).catch((error) => {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return 'UNKNOWN'
  })
  switch (output.trim()) {
    case 'RELEASED':
      return 'released'
    case 'LOST':
      return 'lost'
    default:
      return 'unknown'
  }
}

export async function releaseRelayGcClaimWithRetry(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  token: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST
): Promise<RelayGcClaimReleaseResult> {
  let result: RelayGcClaimReleaseResult = 'unknown'
  for (let attempt = 0; attempt < 3 && result === 'unknown'; attempt++) {
    result = await releaseRelayGcClaim(conn, remoteRelayDir, token, host)
  }
  return result
}

/** The GC claim still read held (or unreadable) when the wait's deadline came. */
class RelayGcClaimBusyError extends Error {
  constructor(claimPath: string) {
    super(`The relay cleanup claim at ${claimPath} was still held when the wait ran out.`)
    this.name = 'RelayGcClaimBusyError'
  }
}

/**
 * Waits for a GC claim to clear, stealing it once stale. `deadlineAt` (a Date.now() time) bounds
 * the wait: an error that never clears (an unreadable probe, a failing steal) reads as "claimed"
 * on every pass, and must not hold a connect, and every connect queued behind it, forever.
 * Past the deadline it throws `busyError()`, else a RelayGcClaimBusyError. `onClaimed` reports a
 * held claim (on the first held pass, then each minute) with the time left before it gives up.
 */
export async function waitForRelayGcClaimRelease(
  conn: RemoteInstallTransport,
  remoteRelayDir: string,
  host: RemoteHostPlatform = DEFAULT_REMOTE_HOST,
  signal?: AbortSignal,
  {
    deadlineAt = Date.now() + RELAY_GC_CLAIM_STALE_SECONDS * 1000 + 60_000,
    busyError,
    onClaimed
  }: {
    deadlineAt?: number
    busyError?: () => Error
    onClaimed?: (givesUpInMs: number) => void
  } = {}
): Promise<void> {
  let lastReportAt = Number.NEGATIVE_INFINITY
  while (true) {
    // A transport that refuses every command (a stopped distro's no-boot fence) would read
    // "claimed" until the deadline; its refusal ends the wait at once.
    const claimed = await isRelayGcClaimed(conn, remoteRelayDir, host, signal).catch((error) => {
      if (isUnconfirmedSshCommandTermination(error) || isRemoteTransportRefusal(error)) {
        throw error
      }
      return true
    })
    signal?.throwIfAborted()
    if (!claimed) {
      return
    }
    if (onClaimed && Date.now() - lastReportAt >= CLAIM_WAIT_REPORT_MS) {
      lastReportAt = Date.now()
      onClaimed(Math.max(0, deadlineAt - lastReportAt))
    }
    const claimPath = relayGcClaimPath(remoteRelayDir)
    const recovered = await stealInstallLock(conn, host, claimPath, RELAY_GC_CLAIM_STALE_SECONDS, {
      signal
    }).catch((error) => {
      if (isUnconfirmedSshCommandTermination(error) || isRemoteTransportRefusal(error)) {
        throw error
      }
      return 'BUSY'
    })
    signal?.throwIfAborted()
    // An uncertain release may leave a successor at the stable path; probe again at once.
    let probeAgainNow = false
    if (recovered.trim().endsWith('OK')) {
      const token = await writeRelayGcClaimOwner(conn, remoteRelayDir, host, signal)
      if (token) {
        const release = await releaseRelayGcClaim(conn, remoteRelayDir, token, host)
        if (release === 'released') {
          return
        }
      }
      probeAgainNow = true
    }
    if (Date.now() >= deadlineAt) {
      throw busyError?.() ?? new RelayGcClaimBusyError(claimPath)
    }
    if (probeAgainNow) {
      continue
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        clearTimeout(timer)
        reject(signal?.reason)
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        resolve()
      }, 1_000)
      signal?.addEventListener('abort', onAbort, { once: true })
      if (signal?.aborted) {
        onAbort()
      }
    })
  }
}
