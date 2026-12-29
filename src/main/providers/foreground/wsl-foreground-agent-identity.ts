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

export {
  parseWslForegroundProcessRows,
  selectWslForegroundAgentCandidate
} from './wsl-foreground-agent-processes'
export { buildWslForegroundVerificationScript } from './wsl-foreground-agent-verification-script'

const FOREGROUND_TABLE_TIMEOUT_MS = 5_000
const FOREGROUND_VERIFY_TIMEOUT_MS = 8_000
const queuedReads = new Map<string, Promise<VerifiedForegroundProcessProof | null>>()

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
  const { stepScriptTarget } = args
  // WSL resolves distro names case-insensitively.
  const key = JSON.stringify([(distro ?? '').toLowerCase(), paneKey, stepScriptTarget])
  const queued = queuedReads.get(key)
  if (queued) {
    return queued
  }
  // Only requests queued before the guest sample starts can share its proof.
  const read = Promise.resolve()
    .then(() => {
      queuedReads.delete(key)
      return resolveWslForegroundProof(distro, paneKey, stepScriptTarget)
    })
    .catch(() => null)
  queuedReads.set(key, read)
  return read
}
