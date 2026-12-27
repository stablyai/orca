import { createHash } from 'node:crypto'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { normalizeProcessStartToken } from './foreground-process-executable-reader'

export type VerifiedForegroundProcessProof = {
  verifiedForegroundAgent: TuiAgent
  verifiedForegroundProcessKey: string
}

export type VerifiedForegroundProcessEvidence = {
  verifiedForegroundAgent?: TerminalAgent | null
  verifiedForegroundProcessKey?: string
}

/** null = verification required but failed; undefined = the host did not run verification. */
export type VerifiedForegroundProcessOutcome = VerifiedForegroundProcessProof | null | undefined

const PROCESS_KEY_PREFIX = 'fg1'
const PROCESS_KEY_DOMAIN = 'orca-foreground-process'

/** Opaque identity of the verified process: platform, pid and normalized start/creation marker only. */
function createVerifiedForegroundProcessKey(
  platform: NodeJS.Platform | 'wsl',
  pid: number,
  startToken: string
): string {
  const digest = createHash('sha256')
    .update(`${PROCESS_KEY_DOMAIN}\0${platform}\0${pid}\0${normalizeProcessStartToken(startToken)}`)
    .digest('hex')
  return `${PROCESS_KEY_PREFIX}-${digest}`
}

export function verifiedForegroundProcessProof(
  verifiedForegroundAgent: TuiAgent,
  platform: NodeJS.Platform | 'wsl',
  pid: number,
  startToken: string
): VerifiedForegroundProcessProof {
  return {
    verifiedForegroundAgent,
    verifiedForegroundProcessKey: createVerifiedForegroundProcessKey(platform, pid, startToken)
  }
}

/** Emit a process key only alongside the matching positive verified agent. */
export function verifiedForegroundProcessEvidence(
  outcome: VerifiedForegroundProcessOutcome | VerifiedForegroundProcessEvidence
): VerifiedForegroundProcessEvidence {
  if (outcome === undefined) {
    return {}
  }
  if (outcome === null) {
    return { verifiedForegroundAgent: null }
  }
  const agent = outcome.verifiedForegroundAgent
  if (agent === undefined) {
    return {}
  }
  if (agent === null) {
    return { verifiedForegroundAgent: null }
  }
  const key =
    'verifiedForegroundProcessKey' in outcome ? outcome.verifiedForegroundProcessKey : undefined
  return key
    ? { verifiedForegroundAgent: agent, verifiedForegroundProcessKey: key }
    : { verifiedForegroundAgent: agent }
}
