import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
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
const readsInFlight = new Map<string, Promise<TuiAgent | null>>()

async function canReadWslDistro(distro: string | undefined): Promise<boolean> {
  return distro ? isWslDistroRunning(distro) : isWslDistroRunningForBackgroundWork(undefined)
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
      maxOutputBytes: 1_048_576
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
      maxOutputBytes: 32_768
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

async function resolveWslForegroundAgent(
  distro: string | undefined,
  paneKey: string
): Promise<TuiAgent | null> {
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
  return (await verifyWslForegroundCandidate(distro, candidate)) ? candidate.agent : null
}

/** Resolve and statically verify a WSL pane's foreground agent without executing the candidate. */
export function resolveVerifiedWslForegroundAgent(args: {
  distro?: string | null
  paneKey?: string | null
}): Promise<TuiAgent | null> {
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
  const read = resolveWslForegroundAgent(distro, paneKey)
    .catch(() => null)
    .finally(() => {
      readsInFlight.delete(key)
    })
  readsInFlight.set(key, read)
  return read
}
