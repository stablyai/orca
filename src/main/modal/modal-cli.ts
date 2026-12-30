// Talks to Modal through the user's own `modal` command, because Modal has no REST API.
// Read-only: nothing here creates, stops or changes anything on Modal.
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { ProcessResult, ProcessSpec } from '@orca/process-host/process-spec'
import { z } from 'zod'
import {
  MODAL_FAILURE_COPY,
  type ModalAccount,
  type ModalContainer,
  type ModalContainerListResult,
  type ModalFailure,
  type ModalFailureCode,
  type ModalToken
} from '#shared/modal/modal-connection'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { stripAnsiEscapeSequences } from '#shared/terminal/protocol/escape/ansi-escape-sequences'
import { isMissingCommandBinaryError } from '../git/command-runner/process-capture/exec-error'
import { orcaUserDir } from '../credentials/orca-user-directory'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { withConfiguredProxyEnv } from '../network/configured-proxy-child-env'

const MODAL_CLI_TIMEOUT_MS = 30_000
const MODAL_CLI_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const DETAIL_MAX_LENGTH = 400

// Why removed: any of these would make the CLI sign in as someone else, or send the saved token
// to a server other than Modal's. Override headers are applied after the token headers, and
// MODAL_IS_REMOTE makes the client drop the token and act as a container.
const OTHER_MODAL_AUTH_ENV_KEYS = new Set([
  'MODAL_SERVER_URL',
  'MODAL_OVERRIDE_HEADERS',
  'MODAL_IS_REMOTE',
  'MODAL_ACCESS_TOKEN',
  'MODAL_OIDC_TOKEN_FILE',
  'MODAL_OIDC_TRUST_ID',
  'MODAL_OAUTH_REFRESH_TOKEN',
  'MODAL_OAUTH_CLIENT_ID',
  'MODAL_OAUTH_JWT_KEY',
  'MODAL_PROFILE'
])

export type ModalCliDeps = {
  run?: (spec: ProcessSpec) => Promise<ProcessResult>
  /** The absolute path of `modal`, or null when it is not installed. */
  resolveProgram?: () => Promise<string | null>
  env?: NodeJS.ProcessEnv
}

/** The child's environment: only the saved token, whatever ~/.modal.toml or the parent says. */
export function buildModalCliEnv(token: ModalToken, baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!OTHER_MODAL_AUTH_ENV_KEYS.has(key.toUpperCase())) {
      env[key] = value
    }
  }
  // Why a file that is never created, in a folder only this user writes: ~/.modal.toml can also
  // name another sign-in or server, and the CLI reads no config when this path does not exist.
  env.MODAL_CONFIG_PATH = join(orcaUserDir(), 'modal-cli-no-config.toml')
  env.MODAL_TOKEN_ID = token.tokenId
  env.MODAL_TOKEN_SECRET = token.tokenSecret
  // Plain text keeps the answers parseable.
  env.NO_COLOR = '1'
  return env
}

function failure(code: ModalFailureCode, detail?: string): ModalFailure {
  return { ok: false, code, error: MODAL_FAILURE_COPY[code], ...(detail ? { detail } : {}) }
}

/** The CLI's last words, safe to show: no colors, no token secret, bounded. */
function describeCliOutput(result: ProcessResult, token: ModalToken): string | undefined {
  const text = stripAnsiEscapeSequences(result.stderr.trim() || result.stdout.trim())
    .split(token.tokenSecret)
    .join('<token secret>')
    .trim()
  return text ? text.slice(-DETAIL_MAX_LENGTH) : undefined
}

function classifyCliFailure(result: ProcessResult, token: ModalToken): ModalFailure {
  const detail = describeCliOutput(result, token)
  const text = detail?.toLowerCase() ?? ''
  if (
    /unauthenticated|autherror|not authenticated|token.*(invalid|malformed|missing|expired|not found)|invalid.*token|credentials/.test(
      text
    )
  ) {
    return failure('tokenRejected', detail)
  }
  if (
    /could not connect|connection|unavailable|name resolution|dns|network|timed out|deadline/.test(
      text
    )
  ) {
    return failure('unreachable', detail)
  }
  return failure('failed', detail)
}

type CliAnswer = { ok: true; stdout: string } | ModalFailure

async function runModalCli(
  args: string[],
  token: ModalToken,
  deps: ModalCliDeps
): Promise<CliAnswer> {
  const baseEnv = deps.env ?? process.env
  const program = await (deps.resolveProgram ?? (() => resolveCommandOnLocalPath('modal')))()
  if (!program) {
    return failure('cliMissing')
  }
  let result: ProcessResult
  try {
    result = await (deps.run ?? runProcess)({
      program,
      args,
      env: buildModalCliEnv(token, withConfiguredProxyEnv(baseEnv) ?? baseEnv),
      timeoutMs: MODAL_CLI_TIMEOUT_MS,
      maxOutputBytes: MODAL_CLI_MAX_OUTPUT_BYTES
    })
  } catch (error) {
    // A path that vanished between lookup and spawn reads as not installed.
    return isMissingCommandBinaryError(error) ? failure('cliMissing') : failure('failed')
  }
  if (result.timedOut) {
    return failure('timedOut')
  }
  if (result.code !== 0) {
    return classifyCliFailure(result, token)
  }
  return { ok: true, stdout: result.stdout }
}

function readLabeledLine(lines: string[], label: string): string | null {
  const prefix = `${label}:`
  const line = lines.find((candidate) => candidate.startsWith(prefix))
  return line ? line.slice(prefix.length).trim() || null : null
}

/** `modal token info` prints "Label: value (id)" lines; the id in parentheses is dropped. */
export function parseModalTokenInfo(stdout: string): ModalAccount {
  const lines = stripAnsiEscapeSequences(stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
  const withoutId = (value: string | null): string | null =>
    value?.replace(/\s*\([^()]*\)\s*$/, '').trim() || null
  return {
    tokenId: readLabeledLine(lines, 'Token'),
    workspace: withoutId(readLabeledLine(lines, 'Workspace')),
    identity: withoutId(readLabeledLine(lines, 'User') ?? readLabeledLine(lines, 'Service User'))
  }
}

/** Asks Modal who the token belongs to; a zero exit is the proof that Modal accepted it. */
export async function checkModalToken(
  token: ModalToken,
  deps: ModalCliDeps = {}
): Promise<{ ok: true; account: ModalAccount } | ModalFailure> {
  const answer = await runModalCli(['token', 'info'], token, deps)
  if (!answer.ok) {
    return answer
  }
  const account = parseModalTokenInfo(answer.stdout)
  return { ok: true, account: { ...account, tokenId: account.tokenId ?? token.tokenId } }
}

const ContainerRow = lazyZodSchema(() =>
  z.object({
    container_id: z.string().min(1),
    app_id: z.string().nullish(),
    app_name: z.string().nullish(),
    start_time: z.string().nullish()
  })
)

/** `modal container list --json` prints one array; a row Orca cannot read is skipped. */
export function parseModalContainerList(stdout: string): ModalContainer[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!Array.isArray(parsed)) {
    return null
  }
  const containers: ModalContainer[] = []
  for (const raw of parsed) {
    const row = ContainerRow.safeParse(raw)
    if (!row.success) {
      continue
    }
    const startTime = row.data.start_time?.trim()
    containers.push({
      containerId: row.data.container_id,
      appId: row.data.app_id?.trim() || null,
      appName: row.data.app_name?.trim() || null,
      startedAt: startTime && startTime !== 'Pending' ? startTime : null
    })
  }
  return containers
}

export async function listModalContainers(
  token: ModalToken,
  options: { environment?: string } = {},
  deps: ModalCliDeps = {}
): Promise<ModalContainerListResult> {
  const args = ['container', 'list', '--json']
  if (options.environment) {
    args.push('--env', options.environment)
  }
  const answer = await runModalCli(args, token, deps)
  if (!answer.ok) {
    return answer
  }
  const containers = parseModalContainerList(answer.stdout)
  return containers ? { ok: true, containers } : failure('unexpectedAnswer')
}
