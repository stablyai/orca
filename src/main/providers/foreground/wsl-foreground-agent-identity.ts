import { isDeepStrictEqual } from 'node:util'
import type { StepScriptTarget } from '#shared/agent-launch/catalog/agent-executable-identity'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import {
  isWslDistroRunning,
  isWslDistroRunningForBackgroundWork
} from '../../wsl/discovery/wsl-background-distro-gate'
import {
  buildWslForegroundProcessScript,
  parseWslForegroundProcessRows,
  selectWslForegroundAgentCandidate,
  type WslForegroundAgentCandidate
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

async function readWslForegroundCandidate(
  distro: string | undefined,
  paneKey: string,
  stepScriptTarget?: StepScriptTarget,
  verify?: WslForegroundAgentCandidate
): Promise<WslForegroundAgentCandidate | null> {
  if (!(await canReadWslDistro(distro))) {
    return null
  }
  const script = verify
    ? buildWslForegroundVerificationScript(verify)
    : buildWslForegroundProcessScript(paneKey)
  if (!script) {
    return null
  }
  const result = await runWslProcess({
    ...(distro ? { distro } : {}),
    script,
    loginPath: 'none',
    timeoutMs: verify ? FOREGROUND_VERIFY_TIMEOUT_MS : FOREGROUND_TABLE_TIMEOUT_MS,
    maxOutputBytes: 1_048_576,
    canStart: () => canStartWslForegroundRead(distro)
  })
  if (
    result.code !== 0 ||
    result.timedOut ||
    result.outputTruncated ||
    (verify && !result.stdout.split(/\r?\n/).includes(WSL_FOREGROUND_VERIFIED))
  ) {
    return null
  }
  const rows = parseWslForegroundProcessRows(result.stdout, stepScriptTarget)
  return rows && selectWslForegroundAgentCandidate(rows, paneKey, stepScriptTarget)
}

async function resolveWslForegroundProof(
  distro: string | undefined,
  paneKey: string,
  stepScriptTarget?: StepScriptTarget
): Promise<VerifiedForegroundProcessProof | null> {
  const candidate = await readWslForegroundCandidate(distro, paneKey, stepScriptTarget)
  if (!candidate) {
    return null
  }
  // The verification script samples the group again in the same guest invocation.
  const fresh = await readWslForegroundCandidate(distro, paneKey, stepScriptTarget, candidate)
  return isDeepStrictEqual(candidate, fresh)
    ? verifiedForegroundProcessProof(candidate.agent, 'wsl', candidate.pid, candidate.startToken)
    : null
}

/** Resolve and statically verify a WSL pane's foreground agent without executing the candidate. */
export function resolveVerifiedWslForegroundAgentProof(args: {
  distro?: string | null
  paneKey?: string | null
  stepScriptTarget?: StepScriptTarget
}): Promise<VerifiedForegroundProcessProof | null> {
  const paneKey = args.paneKey?.trim()
  if (!paneKey) {
    return Promise.resolve(null)
  }
  const distro = args.distro?.trim() || undefined
  // WSL resolves distro names case-insensitively.
  const key = JSON.stringify([(distro ?? '').toLowerCase(), paneKey, args.stepScriptTarget])
  const existing = readsInFlight.get(key)
  if (existing) {
    return existing
  }
  const read = resolveWslForegroundProof(distro, paneKey, args.stepScriptTarget)
    .catch(() => null)
    .finally(() => {
      readsInFlight.delete(key)
    })
  readsInFlight.set(key, read)
  return read
}
