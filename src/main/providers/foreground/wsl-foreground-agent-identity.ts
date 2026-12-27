import { runWslProcess } from '../../wsl/execution/wsl-runner'
import {
  isWslDistroRunning,
  isWslDistroRunningForBackgroundWork
} from '../../wsl/discovery/wsl-background-distro-gate'
import {
  buildWslForegroundProcessScript,
  parseWslForegroundProcessRows,
  selectWslForegroundAgentCandidate,
  type WslForegroundAgentCandidate,
  type WslForegroundProcessRow
} from './wsl-foreground-agent-processes'
import {
  WSL_FOREGROUND_VERIFIED,
  buildWslForegroundVerificationScript
} from './wsl-foreground-agent-verification-script'
import {
  verifiedForegroundProcessProof,
  type VerifiedForegroundProcessProof
} from './verified-foreground-process-proof'

export { buildWslForegroundProcessScript } from './wsl-foreground-agent-processes'
export {
  parseWslForegroundProcessRows,
  selectWslForegroundAgentCandidate
} from './wsl-foreground-agent-processes'
export { buildWslForegroundVerificationScript } from './wsl-foreground-agent-verification-script'
export type {
  WslForegroundAgentCandidate,
  WslForegroundProcessRow
} from './wsl-foreground-agent-processes'

const FOREGROUND_TABLE_TIMEOUT_MS = 5_000
const FOREGROUND_VERIFY_TIMEOUT_MS = 8_000
const readsInFlight = new Map<string, Promise<VerifiedForegroundProcessProof | null>>()

async function canReadWslDistro(
  distro: string | undefined,
  options?: { startedAfter?: number }
): Promise<boolean> {
  return distro
    ? options
      ? isWslDistroRunning(distro, options)
      : isWslDistroRunning(distro)
    : isWslDistroRunningForBackgroundWork(undefined)
}

function canStartWslForegroundRead(distro: string | undefined): Promise<boolean> {
  return canReadWslDistro(distro, { startedAfter: performance.now() })
}

async function readWslForegroundRows(
  distro: string | undefined,
  paneKey: string
): Promise<WslForegroundProcessRow[] | null> {
  try {
    const result = await runWslProcess({
      ...(distro ? { distro } : {}),
      script: buildWslForegroundProcessScript(paneKey),
      loginPath: 'none',
      timeoutMs: FOREGROUND_TABLE_TIMEOUT_MS,
      maxOutputBytes: 1_048_576,
      canStart: () => canStartWslForegroundRead(distro)
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return null
    }
    return parseWslForegroundProcessRows(result.stdout)
  } catch {
    return null
  }
}

async function verifyWslForegroundCandidate(
  distro: string | undefined,
  candidate: WslForegroundAgentCandidate
): Promise<boolean> {
  const script = buildWslForegroundVerificationScript(candidate)
  if (!script) {
    return false
  }
  try {
    const result = await runWslProcess({
      ...(distro ? { distro } : {}),
      script,
      loginPath: 'none',
      timeoutMs: FOREGROUND_VERIFY_TIMEOUT_MS,
      maxOutputBytes: 32_768,
      canStart: () => canStartWslForegroundRead(distro)
    })
    return (
      !result.timedOut &&
      !result.outputTruncated &&
      result.code === 0 &&
      result.stdout.split(/\r?\n/).includes(WSL_FOREGROUND_VERIFIED)
    )
  } catch {
    return false
  }
}

async function resolveWslForegroundProof(
  distro: string | undefined,
  paneKey: string
): Promise<VerifiedForegroundProcessProof | null> {
  if (!(await canReadWslDistro(distro))) {
    return null
  }
  const rows = await readWslForegroundRows(distro, paneKey)
  if (!rows) {
    return null
  }
  const candidate = selectWslForegroundAgentCandidate(rows, paneKey)
  if (!candidate) {
    return null
  }
  if (!(await canReadWslDistro(distro))) {
    return null
  }
  return (await verifyWslForegroundCandidate(distro, candidate))
    ? verifiedForegroundProcessProof(candidate.agent, 'wsl', candidate.pid, candidate.startToken)
    : null
}

/** Resolve and statically verify a WSL pane's foreground agent without executing the candidate. */
export function resolveVerifiedWslForegroundAgentProof(args: {
  distro?: string | null
  paneKey?: string | null
}): Promise<VerifiedForegroundProcessProof | null> {
  const paneKey = args.paneKey?.trim()
  if (!paneKey) {
    return Promise.resolve(null)
  }
  const distro = args.distro?.trim() || undefined
  // WSL resolves distro names case-insensitively.
  const key = `${(distro ?? '').toLowerCase()}\0${paneKey}`
  const existing = readsInFlight.get(key)
  if (existing) {
    return existing
  }
  const read = resolveWslForegroundProof(distro, paneKey)
    .catch(() => null)
    .finally(() => {
      readsInFlight.delete(key)
    })
  readsInFlight.set(key, read)
  return read
}
