import { createHash } from 'node:crypto'
import { runProcess } from '@orca/process-host'
import { resolveHiddenProbeCwdAsync } from '../../../lib/hidden-probe-cwd'
import { resolveQoderCli, type ResolvedQoderCli } from './qoder-cli-command'

const QODER_STATUS_TIMEOUT_MS = 8_000
const QODER_STATUS_MAX_OUTPUT_BYTES = 64 * 1024

export type QoderAuthStatusResult = {
  cliFound: boolean
  loggedIn: boolean
  error: string | null
  failureKind?: 'parse' | 'usage-unavailable'
  /** Opaque login hash for stale-usage guards; never contains raw account fields. */
  authProvenance?: string
}

const QODER_IDENTITY_KEYS = [
  'email',
  'username',
  'user_id',
  'uid',
  'id',
  'account_id',
  'org_id',
  'organization_id',
  'tenant_id',
  'team_id'
] as const

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function identityPart(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase()
    return trimmed || null
  }
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null
}

function qoderAuthProvenance(record: Record<string, unknown>): string | undefined {
  const identity = QODER_IDENTITY_KEYS.flatMap((key) => {
    const value = identityPart(record[key])
    return value ? [[key, value] as const] : []
  })
  if (identity.length === 0) {
    return record.logged_in === true ? 'qoder:default' : undefined
  }
  const digest = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 16)
  return `qoder:${digest}`
}

export function parseQoderStatusJson(
  stdout: string
): { loggedIn: boolean; authProvenance?: string } | null {
  const trimmed = stdout.trim()
  if (!trimmed) {
    return null
  }
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start === -1 || end <= start) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1))
  } catch {
    return null
  }
  if (!isJsonRecord(parsed)) {
    return null
  }
  const authProvenance = qoderAuthProvenance(parsed)
  return {
    loggedIn: parsed.logged_in === true,
    ...(authProvenance ? { authProvenance } : {})
  }
}

export async function readQoderAuthStatus(
  options: {
    cli?: ResolvedQoderCli | null
    signal?: AbortSignal
    runCommand?: typeof runProcess
  } = {}
): Promise<QoderAuthStatusResult> {
  const cli = options.cli !== undefined ? options.cli : await resolveQoderCli()
  if (!cli) {
    return { cliFound: false, loggedIn: false, error: 'Qoder CLI not found.' }
  }
  const run = options.runCommand ?? runProcess
  try {
    const cwd = await resolveHiddenProbeCwdAsync()
    const result = await run({
      program: cli.program,
      args: ['status', '-o', 'json'],
      env: cli.env,
      cwd,
      timeoutMs: QODER_STATUS_TIMEOUT_MS,
      maxOutputBytes: QODER_STATUS_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
    if (result.timedOut || result.signal !== null) {
      return {
        cliFound: true,
        loggedIn: false,
        error: 'Timed out reading Qoder status.',
        failureKind: 'usage-unavailable'
      }
    }
    const parsed = parseQoderStatusJson(result.stdout)
    if (!parsed) {
      return {
        cliFound: true,
        loggedIn: false,
        error: 'Could not parse Qoder status output.',
        failureKind: 'parse'
      }
    }
    return {
      cliFound: true,
      loggedIn: parsed.loggedIn,
      error: null,
      ...(parsed.authProvenance ? { authProvenance: parsed.authProvenance } : {})
    }
  } catch (error) {
    return {
      cliFound: true,
      loggedIn: false,
      error: error instanceof Error ? error.message : 'Failed to inspect Qoder status.',
      failureKind: 'usage-unavailable'
    }
  }
}
