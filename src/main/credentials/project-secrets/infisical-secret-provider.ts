import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execPath } from 'node:process'
import { runProcess } from '@orca/process-host'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { InfisicalHostAuthSelection } from '#shared/project/secrets/project-secret-types'
import { resolveWindowsCmdShimAsync } from '@orca/process-host/windows-cmd-shim-resolution'
import { resolveWindowsPathExecutableDetailedAsync } from '@orca/process-host/windows-path-executable'
import {
  InfisicalBindingInput,
  InfisicalConnector
} from '#shared/project/secrets/infisical-secret-schema'

export type InfisicalQuery = {
  name: string
  infisicalProjectId: string
  environment: string
  path: string
  secretKey: string
}

/** Supplied by the executing host. Each batch uses one instance and machine identity. */
export type InfisicalHostContext = {
  domain?: string
  deadline?: number
  credentialRevision?: string
  pinned?: boolean
  environmentBacked?: boolean
  credentials: {
    INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN?: string
    INFISICAL_TOKEN?: string
  }
}

export function infisicalHostCredentialsChanged(
  previous: InfisicalHostContext | undefined,
  host: InfisicalHostContext
): boolean {
  return (
    previous?.domain !== host.domain ||
    previous?.credentials.INFISICAL_TOKEN !== host.credentials.INFISICAL_TOKEN ||
    previous?.credentials.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN !==
      host.credentials.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN
  )
}

export type InfisicalResolution = {
  auth:
    | { mode: 'machine'; host: InfisicalHostContext }
    | (Extract<InfisicalHostAuthSelection, { mode: 'cli-session' }> & {
        domain?: string
        deadline?: number
      })
    | { mode: 'stale' | 'unconfigured' | 'refused' }
  infisicalProjectId: string
  environment: string
  path: string
}

export function infisicalResolutionScope(
  infisical: InfisicalResolution | undefined,
  infisicalGeneration: number
): string {
  return infisical
    ? JSON.stringify([
        infisical.auth.mode === 'machine'
          ? [
              infisical.auth.host.credentialRevision ?? infisicalGeneration,
              infisical.auth.host.domain
            ]
          : null,
        infisical.auth.mode,
        infisical.auth.mode === 'cli-session'
          ? [infisical.auth.profile, infisical.auth.domain]
          : null,
        infisical.infisicalProjectId,
        infisical.environment,
        infisical.path
      ])
    : ''
}

const DEFAULT_DOMAIN = 'https://app.infisical.com'
export const INFISICAL_QUERY_TIMEOUT_MS = 12_000
export const INVALID_INFISICAL_RESPONSE = 'Invalid Infisical CLI response'
export const UNAVAILABLE_INFISICAL_SECRET = 'Infisical secret is missing, hidden, or ambiguous'

export function trustedInfisicalDomain(value: string): string | undefined {
  if (/\p{Cc}/u.test(value)) {
    return undefined
  }
  value = value.replace(/^ +| +$/g, '')
  if (!/^https:\/\/[^/\\@?#\s\p{Cc}]+(?:\/api)?\/?$/iu.test(value)) {
    return undefined
  }
  return URL.canParse(value) ? new URL(value).origin : undefined
}

export function classifyInfisicalCliFailure(stderr: string): string {
  if (/unknown (?:flag|command)|flag provided but not defined/i.test(stderr)) {
    return 'Infisical CLI is incompatible with this query'
  }
  if (
    /\b401\b|\bunauthorized\b|\bTokenError\b|\bjwt (?:expired|malformed)\b|invalid signature|signature could not be verified|token (?:has )?expired|invalid (?:access )?token/i.test(
      stderr
    )
  ) {
    return 'Infisical authentication failed or expired'
  }
  if (/\b403\b|\bforbidden\b|permission denied|access denied/i.test(stderr)) {
    return 'Infisical access denied'
  }
  return 'Infisical CLI query failed'
}

function parseValues(stdout: string, keys: ReadonlySet<string>): Map<string, string> | undefined {
  let rows: unknown
  try {
    rows = JSON.parse(stdout)
  } catch {
    return undefined
  }
  if (!Array.isArray(rows)) {
    return undefined
  }
  const seen = new Set<string>()
  const values = new Map<string, string>()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.secretKey !== 'string') {
      return undefined
    }
    const key: string = row.secretKey
    if (!keys.has(key)) {
      continue
    }
    if (
      seen.has(key) ||
      typeof row.secretValue !== 'string' ||
      (row.secretValueHidden !== undefined && row.secretValueHidden !== false) ||
      isUnavailableInfisicalValue(row.secretValue)
    ) {
      values.delete(key)
    } else {
      values.set(key, row.secretValue)
    }
    seen.add(key)
  }
  return values
}

export function isUnavailableInfisicalValue(value: string): boolean {
  return value === '*not found*' || value === '<hidden-by-infisical>' || value.includes('\0')
}

export function isAbsoluteHostPath(value: string): boolean {
  return (
    path.isAbsolute(value) &&
    (process.platform !== 'win32' || /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(value))
  )
}

export function infisicalCliEnvironment(cwd: string): NodeJS.ProcessEnv {
  const searchPaths = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((entry) => (process.platform === 'win32' ? entry.trim().replace(/^"(.*)"$/, '$1') : entry))
    .filter(isAbsoluteHostPath)
  const network: NodeJS.ProcessEnv = {}
  for (const key of [
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'NO_PROXY',
    'http_proxy',
    'https_proxy',
    'no_proxy'
  ]) {
    if (process.env[key]) {
      network[key] = process.env[key]
    }
  }
  const certFile = process.env.SSL_CERT_FILE
  const certDirs = process.env.SSL_CERT_DIR
  if (certFile && isAbsoluteHostPath(certFile)) {
    network.SSL_CERT_FILE = certFile
  }
  if (certDirs && certDirs.split(path.delimiter).every(isAbsoluteHostPath)) {
    network.SSL_CERT_DIR = certDirs
  }
  return {
    ...network,
    PATH: searchPaths.length ? searchPaths.join(path.delimiter) : path.dirname(execPath),
    ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
    TMPDIR: cwd,
    TMP: cwd,
    TEMP: cwd,
    INFISICAL_DISABLE_TELEMETRY: '1',
    INFISICAL_DISABLE_UPDATE_CHECK: '1',
    DO_NOT_TRACK: '1',
    NO_COLOR: '1',
    LOG_LEVEL: 'fatal'
  }
}

export function machineCliEnvironment(cwd: string): NodeJS.ProcessEnv {
  return {
    ...infisicalCliEnvironment(cwd),
    HOME: cwd,
    USERPROFILE: cwd,
    XDG_CONFIG_HOME: cwd,
    XDG_CACHE_HOME: cwd,
    APPDATA: cwd,
    LOCALAPPDATA: cwd,
    XDG_DATA_HOME: cwd
  }
}

// Untrusted claims may only reject an input. The server still authenticates it.
export function isInfisicalMachineAccessToken(token: string): boolean {
  const parts = token.split('.')
  if (token.length > 8192 || parts.length !== 3 || !parts.every((part) => /^[\w-]+$/.test(part))) {
    return false
  }
  try {
    const claims: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'))
    if (
      !claims ||
      typeof claims !== 'object' ||
      !('authTokenType' in claims) ||
      claims.authTokenType !== 'identityAccessToken'
    ) {
      return false
    }
    if (!('exp' in claims)) {
      return true
    }
    return (
      typeof claims.exp === 'number' &&
      Number.isFinite(claims.exp) &&
      claims.exp * 1000 > Date.now()
    )
  } catch {
    return false
  }
}

export function infisicalTimeRemaining(deadline?: number): number {
  return Math.max(
    0,
    Math.min(
      INFISICAL_QUERY_TIMEOUT_MS,
      deadline === undefined ? INFISICAL_QUERY_TIMEOUT_MS : deadline - Date.now()
    )
  )
}

export async function findInfisicalCli(
  env: NodeJS.ProcessEnv
): Promise<{ program: string; prefixArgs: readonly string[] } | null> {
  if (process.platform !== 'win32') {
    return { program: 'infisical', prefixArgs: [] }
  }
  const exe = await resolveWindowsPathExecutableDetailedAsync('infisical.exe', env)
  if (exe.timedOut) {
    return null
  }
  if (exe.resolved) {
    return { program: exe.resolved, prefixArgs: [] }
  }
  const cmd = await resolveWindowsPathExecutableDetailedAsync('infisical.cmd', env)
  if (!cmd.resolved || cmd.timedOut) {
    return null
  }
  // Use only recognized shims that resolve to an executable without altering the environment.
  const shim = await resolveWindowsCmdShimAsync(cmd.resolved, env)
  return shim && !shim.env && path.extname(shim.program).toLowerCase() === '.exe' ? shim : null
}

export function groupInfisicalQueries(
  queries: readonly InfisicalQuery[],
  errors: Map<string, string>
): Map<string, InfisicalQuery[]> {
  const groups = new Map<string, InfisicalQuery[]>()
  for (const query of queries) {
    const { name, infisicalProjectId, environment, path, secretKey } = query
    const scope = InfisicalConnector.safeParse({
      enabled: true,
      infisicalProjectId,
      environment,
      path
    })
    const binding = InfisicalBindingInput.safeParse({
      projectId: infisicalProjectId,
      name,
      kind: 'infisical',
      secretKey
    })
    if (!scope.success || !binding.success) {
      errors.set(name, 'Invalid Infisical secret reference')
      continue
    }
    const effective = { ...scope.data, name, secretKey: binding.data.secretKey }
    const key = JSON.stringify([
      effective.infisicalProjectId,
      effective.environment,
      effective.path
    ])
    const group = groups.get(key)
    if (group) {
      group.push(effective)
    } else {
      groups.set(key, [effective])
    }
  }
  return groups
}

export async function resolveInfisicalBatch(
  queries: readonly InfisicalQuery[],
  host: InfisicalHostContext
): Promise<{ resolved: Map<string, string>; errors: Map<string, string> }> {
  const resolved = new Map<string, string>()
  const errors = new Map<string, string>()
  const groups = groupInfisicalQueries(queries, errors)
  if (groups.size === 0) {
    return { resolved, errors }
  }

  const fail = (items: readonly InfisicalQuery[], message: string): void => {
    for (const { name } of items) {
      errors.set(name, message)
    }
  }
  const domain = trustedInfisicalDomain(host.domain ?? DEFAULT_DOMAIN)
  const credentials = host.credentials
  const primary = credentials.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN
  const token = primary?.trim() ? primary : credentials.INFISICAL_TOKEN
  if (token && !token.startsWith('st.') && !isInfisicalMachineAccessToken(token)) {
    fail([...groups.values()].flat(), 'Infisical authentication failed or expired')
    return { resolved, errors }
  }
  const timeRemaining = infisicalTimeRemaining(host.deadline)
  if (!timeRemaining) {
    fail([...groups.values()].flat(), 'Infisical CLI query timed out')
    return { resolved, errors }
  }
  const signal = AbortSignal.timeout(timeRemaining)
  if (!domain || !token || !/^[^\s\p{Cc}]+$/u.test(token) || token.startsWith('st.')) {
    fail(
      [...groups.values()].flat(),
      domain
        ? token?.startsWith('st.')
          ? 'Infisical service tokens do not honor the project scope. Configure a machine access token on this host'
          : 'Set INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN or INFISICAL_TOKEN to a machine access token on this host'
        : 'Invalid Infisical host domain'
    )
    return { resolved, errors }
  }

  let cwd: string
  try {
    cwd = await mkdtemp(path.join(tmpdir(), 'orca-infisical-'))
  } catch {
    fail([...groups.values()].flat(), 'Could not isolate the Infisical CLI working directory')
    return { resolved, errors }
  }
  const env = { ...machineCliEnvironment(cwd), INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN: token }
  try {
    const cli = await waitForPromiseWithSignal(findInfisicalCli(env), signal).catch(() => null)
    if (!cli) {
      fail(
        [...groups.values()].flat(),
        signal.aborted
          ? 'Infisical CLI query timed out'
          : 'Install the Infisical CLI as an executable or a supported npm shim on this host'
      )
      return { resolved, errors }
    }
    for (const group of groups.values()) {
      const { infisicalProjectId, environment, path } = group[0]!
      const keys = new Set(group.map((query) => query.secretKey))
      if (signal.aborted) {
        fail(group, 'Infisical CLI query timed out')
        continue
      }
      try {
        const result = await runProcess({
          program: cli.program,
          args: [
            ...cli.prefixArgs,
            'secrets',
            'get',
            `--projectId=${infisicalProjectId}`,
            `--env=${environment}`,
            `--path=${path}`,
            `--domain=${domain}`,
            '--output=json',
            '--silent',
            '--telemetry=false',
            '--log-destination=stderr',
            '--log-format=plain',
            '--recursive=false',
            '--expand=false',
            '--include-imports=false',
            '--secret-overriding=false',
            '--',
            ...keys
          ],
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          signal,
          timeoutMs: INFISICAL_QUERY_TIMEOUT_MS,
          killOnOutputLimit: true
        })
        if (result.timedOut || signal.aborted) {
          fail(group, 'Infisical CLI query timed out')
        } else if (result.outputTruncated) {
          fail(group, INVALID_INFISICAL_RESPONSE)
        } else if (result.code !== 0) {
          fail(group, classifyInfisicalCliFailure(result.stderr))
        } else {
          const values = parseValues(result.stdout, keys)
          for (const { name, secretKey } of group) {
            const value = values?.get(secretKey)
            if (value === undefined) {
              errors.set(name, values ? UNAVAILABLE_INFISICAL_SECRET : INVALID_INFISICAL_RESPONSE)
            } else {
              resolved.set(name, value)
            }
          }
        }
      } catch (error) {
        fail(
          group,
          error instanceof Error && 'code' in error && error.code === 'ENOENT'
            ? 'Infisical CLI is not installed on this host'
            : 'Could not run the Infisical CLI'
        )
      }
    }
  } finally {
    await rm(cwd, { force: true, recursive: true }).catch(() => {})
  }
  return { resolved, errors }
}
