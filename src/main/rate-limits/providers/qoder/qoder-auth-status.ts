import { runProcess } from '@orca/process-host'
import type { QoderSystemDefaultIdentity } from '../../../../shared/agent-accounts/managed-account-types'
import { resolveHiddenProbeCwd } from '../../../lib/hidden-probe-cwd'
import { buildQoderConfigEnv, resolveQoderCli, type ResolvedQoderCli } from './qoder-cli-command'

const QODER_STATUS_TIMEOUT_MS = 8_000
const QODER_STATUS_MAX_OUTPUT_BYTES = 64 * 1024

export type QoderAuthStatusResult = {
  cliFound: boolean
  identity: QoderSystemDefaultIdentity
  error: string | null
}

export function emptyQoderIdentity(): QoderSystemDefaultIdentity {
  return {
    loggedIn: false,
    email: null,
    username: null,
    userType: null,
    orgId: null,
    authSource: null,
    loginMethod: null
  }
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function parseQoderStatusJson(stdout: string): QoderSystemDefaultIdentity | null {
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
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null
  }
  const fields = new Map<string, unknown>(Object.entries(parsed))
  if (fields.get('logged_in') !== true) {
    return emptyQoderIdentity()
  }
  return {
    loggedIn: true,
    email: nonEmptyString(fields.get('email')),
    username: nonEmptyString(fields.get('username')),
    userType: nonEmptyString(fields.get('user_type')),
    orgId: nonEmptyString(fields.get('org_id')),
    authSource: nonEmptyString(fields.get('auth_source')),
    loginMethod: nonEmptyString(fields.get('login_method'))
  }
}

export async function readQoderAuthStatus(
  options: {
    configDir?: string | null
    cli?: ResolvedQoderCli | null
    signal?: AbortSignal
    runCommand?: typeof runProcess
  } = {}
): Promise<QoderAuthStatusResult> {
  const cli = options.cli !== undefined ? options.cli : await resolveQoderCli()
  if (!cli) {
    return { cliFound: false, identity: emptyQoderIdentity(), error: 'Qoder CLI not found.' }
  }
  const run = options.runCommand ?? runProcess
  try {
    const result = await run({
      program: cli.program,
      args: ['status', '-o', 'json'],
      env: buildQoderConfigEnv(cli.env, options.configDir),
      cwd: resolveHiddenProbeCwd(),
      timeoutMs: QODER_STATUS_TIMEOUT_MS,
      maxOutputBytes: QODER_STATUS_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
    if (result.timedOut || result.signal !== null) {
      return {
        cliFound: true,
        identity: emptyQoderIdentity(),
        error: 'Timed out reading Qoder status.'
      }
    }
    const parsed = parseQoderStatusJson(result.stdout)
    if (!parsed) {
      return {
        cliFound: true,
        identity: emptyQoderIdentity(),
        error: 'Could not parse Qoder status output.'
      }
    }
    return { cliFound: true, identity: parsed, error: null }
  } catch (error) {
    return {
      cliFound: true,
      identity: emptyQoderIdentity(),
      error: error instanceof Error ? error.message : 'Failed to inspect Qoder status.'
    }
  }
}
