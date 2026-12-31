import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { InfisicalHostAuthSelectionSchema } from '#shared/project/secrets/infisical-secret-schema'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { writePrivateSecretStoreFile } from './project-secret-sealing'
import {
  classifyInfisicalCliFailure,
  findInfisicalCli,
  groupInfisicalQueries,
  infisicalCliEnvironment,
  INFISICAL_QUERY_TIMEOUT_MS,
  INVALID_INFISICAL_RESPONSE,
  isAbsoluteHostPath,
  isUnavailableInfisicalValue,
  trustedInfisicalDomain,
  UNAVAILABLE_INFISICAL_SECRET,
  type InfisicalQuery
} from './infisical-secret-provider'

const SESSION_UNVERIFIED =
  'Could not verify the Infisical CLI session. Run infisical login for the selected profile on this host.'
const SESSION_UNVERIFIED_WINDOWS =
  'Could not verify the Infisical CLI session. Check that the selected profile is accessible from this Windows account and its Infisical vault, then run infisical login on this host.'
const QUERY_TIMEOUT = 'Infisical CLI query timed out'
const QUERY_FAILED = 'Infisical CLI query failed'
const ACCESS_DENIED = 'Infisical access denied'
const MAX_RECOVERY_CALLS = 12

const SessionStatus = lazyZodSchema(() =>
  z.object({
    sessions: z
      .array(
        z.object({
          principalType: z.literal('user'),
          status: z.literal('authenticated'),
          profile: z.string(),
          domain: z.string(),
          userId: z.string().min(1),
          organization: z.string().optional(),
          subOrganization: z.string().optional(),
          token: z.object({ exp: z.number().int() }),
          verification: z.object({ state: z.literal('verified') })
        })
      )
      .length(1)
  })
)
const TemplateRows = lazyZodSchema(() => z.array(z.tuple([z.string(), z.string(), z.boolean()])))

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    return undefined
  }
}

export function cliSessionEnvironment(cwd: string): NodeJS.ProcessEnv {
  const env = infisicalCliEnvironment(cwd)
  const home = homedir()
  if (!isAbsoluteHostPath(home)) {
    throw new Error('Infisical CLI session requires an absolute host home directory')
  }
  env.HOME = home
  env.XDG_CACHE_HOME = cwd
  if (process.platform === 'win32') {
    env.USERPROFILE = home
  }
  for (const key of [
    'APPDATA',
    'LOCALAPPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_RUNTIME_DIR'
  ]) {
    const value = process.env[key]
    if (value && isAbsoluteHostPath(value)) {
      env[key] = value
    }
  }
  if (process.platform === 'linux') {
    const address = process.env.DBUS_SESSION_BUS_ADDRESS
    if (address) {
      env.DBUS_SESSION_BUS_ADDRESS = address
    }
  }
  return env
}

export function profileDomain(stdout: string, profile: string): string | undefined {
  const profiles = Array.from(stdout.matchAll(/^Profile: ([^\r\n]+)\r?$/gm))
  const domains = Array.from(stdout.matchAll(/^Domain: ([^\r\n]*)\r?$/gm))
  const domain = domains[0]?.[1]
  return profiles.length === 1 && profiles[0]?.[1] === profile && domains.length === 1 && domain
    ? trustedInfisicalDomain(domain)
    : undefined
}

export function sessionIdentity(
  stdout: string,
  profile: string,
  domain: string
): string | undefined {
  const result = SessionStatus.safeParse(parseJson(stdout))
  const session = result.success ? result.data.sessions[0] : undefined
  if (
    !session ||
    session.profile !== profile ||
    trustedInfisicalDomain(session.domain) !== domain ||
    session.token.exp * 1_000 <= Date.now()
  ) {
    return undefined
  }
  return JSON.stringify([
    session.userId,
    session.organization,
    session.subOrganization,
    session.token.exp
  ])
}

function createTemplate(scope: InfisicalQuery, keys: readonly string[]): string {
  const args = [scope.infisicalProjectId, scope.environment, scope.path].map((value) =>
    JSON.stringify(value)
  )
  const rows = keys.map((key) => {
    const ref = [...args, JSON.stringify(key)].join(' ')
    return `{{ $secret := getSecretByName ${ref} }}[{{ toJson $secret.Key }},{{ toJson $secret.Value }},{{ toJson $secret.SecretValueHidden }}]`
  })
  return `[${rows.join(',')}]`
}

export async function resolveInfisicalCliSessionBatch(
  queries: readonly InfisicalQuery[],
  host: { profile: string; domain?: string; timeoutMs?: number }
): Promise<{ resolved: Map<string, string>; errors: Map<string, string> }> {
  const resolved = new Map<string, string>()
  const errors = new Map<string, string>()
  const groups = groupInfisicalQueries(queries, errors)
  const batch = { resolved, errors }
  if (groups.size === 0) {
    return batch
  }
  function failBatch(message: string) {
    resolved.clear()
    for (const group of groups.values()) {
      for (const { name } of group) {
        errors.set(name, message)
      }
    }
    return batch
  }

  const selection = InfisicalHostAuthSelectionSchema.safeParse({
    mode: 'cli-session',
    profile: host.profile
  })
  if (!selection.success || selection.data.mode !== 'cli-session') {
    return failBatch('Invalid Infisical CLI profile')
  }
  const { profile } = selection.data
  const hostDomain = host.domain === undefined ? undefined : trustedInfisicalDomain(host.domain)
  if (host.domain !== undefined && !hostDomain) {
    return failBatch('Invalid Infisical host domain')
  }
  if (host.timeoutMs !== undefined && host.timeoutMs <= 0) {
    return failBatch(QUERY_TIMEOUT)
  }

  const sessionUnverified =
    process.platform === 'win32' ? SESSION_UNVERIFIED_WINDOWS : SESSION_UNVERIFIED
  const signal = AbortSignal.timeout(
    Math.max(0, Math.min(host.timeoutMs ?? INFISICAL_QUERY_TIMEOUT_MS, INFISICAL_QUERY_TIMEOUT_MS))
  )
  let cwd: string | undefined
  try {
    cwd = await mkdtemp(path.join(tmpdir(), 'orca-infisical-session-'))
    const env = cliSessionEnvironment(cwd)
    const cli = await waitForPromiseWithSignal(findInfisicalCli(env), signal)
    if (!cli) {
      return failBatch('Install the Infisical CLI on this host')
    }
    const commonArgs = [
      `--profile=${profile}`,
      '--silent',
      '--telemetry=false',
      '--log-destination=stderr',
      '--log-format=plain'
    ]
    const run = (args: readonly string[]) => {
      signal.throwIfAborted()
      return runProcess({
        program: cli.program,
        args: [...cli.prefixArgs, ...args, ...commonArgs],
        cwd,
        env,
        signal,
        timeoutMs: INFISICAL_QUERY_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'pipe'],
        killOnOutputLimit: true
      })
    }
    const checkedRun = async (args: readonly string[]) => {
      const result = await run(args)
      signal.throwIfAborted()
      if (result.timedOut) {
        throw new Error(QUERY_TIMEOUT)
      }
      if (result.outputTruncated) {
        throw new Error(INVALID_INFISICAL_RESPONSE)
      }
      return result
    }

    // Discover local metadata before login status can send credentials over the network.
    let domain = hostDomain
    if (!domain) {
      const current = await checkedRun(['profile', 'current'])
      domain = current.code === 0 ? profileDomain(current.stdout, profile) : undefined
      if (!domain) {
        return failBatch(sessionUnverified)
      }
    }
    const domainArg = `--domain=${domain}`
    const verify = async () => {
      const status = await checkedRun(['login', 'status', '--json', domainArg])
      return status.code === 0 ? sessionIdentity(status.stdout, profile, domain) : undefined
    }
    const before = await verify()
    if (!before) {
      return failBatch(sessionUnverified)
    }

    const exportFailure = await readSessionTemplates({
      cwd,
      domainArg,
      signal,
      checkedRun,
      groups,
      resolved,
      errors,
      sessionUnverified
    })
    if (exportFailure) {
      return failBatch(exportFailure)
    }
    // Each export opens the profile independently. Discard values if the session changed or ended.
    return resolved.size > 0 && (await verify()) !== before ? failBatch(sessionUnverified) : batch
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.message === QUERY_TIMEOUT)) {
      return failBatch(QUERY_TIMEOUT)
    }
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return failBatch('Infisical CLI is not installed on this host')
    }
    return failBatch(
      error instanceof Error && error.message === INVALID_INFISICAL_RESPONSE
        ? INVALID_INFISICAL_RESPONSE
        : QUERY_FAILED
    )
  } finally {
    if (cwd) {
      await rm(cwd, { force: true, recursive: true }).catch(() => {})
    }
  }
}

async function readSessionTemplates({
  cwd,
  domainArg,
  signal,
  checkedRun,
  groups,
  resolved,
  errors,
  sessionUnverified
}: {
  cwd: string
  domainArg: string
  signal: AbortSignal
  checkedRun: (args: readonly string[]) => ReturnType<typeof runProcess>
  groups: ReadonlyMap<string, InfisicalQuery[]>
  resolved: Map<string, string>
  errors: Map<string, string>
  sessionUnverified: string
}): Promise<string | undefined> {
  const templatePath = path.join(cwd, 'secrets.tmpl')
  let recoveryCalls = 0
  for (const group of groups.values()) {
    const scope = group[0]!
    const aliasesByKey = new Map<string, string[]>()
    for (const { name, secretKey } of group) {
      const aliases = aliasesByKey.get(secretKey)
      if (aliases) {
        aliases.push(name)
      } else {
        aliasesByKey.set(secretKey, [name])
      }
    }
    const pending = [[...aliasesByKey.keys()]]
    while (pending.length > 0) {
      const keys = pending.pop()!
      signal.throwIfAborted()
      await writePrivateSecretStoreFile(templatePath, createTemplate(scope, keys))
      const result = await checkedRun([
        'export',
        `--template=${templatePath}`,
        `--projectId=${scope.infisicalProjectId}`,
        `--env=${scope.environment}`,
        `--path=${scope.path}`,
        domainArg
      ])
      if (result.code !== 0) {
        const failure = classifyInfisicalCliFailure(result.stderr)
        if (
          failure === 'Infisical authentication failed or expired' ||
          /not logged in|not authenticated|find your logged in details|profile belongs to a different instance|system keyring unavailable/i.test(
            result.stderr
          )
        ) {
          return sessionUnverified
        }
        const missing =
          /\b(?:response code|status(?:-code)?)\s*[:=]\s*404\b|\bsecret (?:was )?not found\b/i.test(
            result.stderr
          )
        if (
          (missing || failure === ACCESS_DENIED) &&
          keys.length > 1 &&
          recoveryCalls + 2 <= MAX_RECOVERY_CALLS
        ) {
          recoveryCalls += 2
          const middle = Math.floor(keys.length / 2)
          pending.push(keys.slice(middle), keys.slice(0, middle))
          continue
        }
        for (const key of keys) {
          for (const alias of aliasesByKey.get(key) ?? []) {
            errors.set(
              alias,
              keys.length > 1 && (missing || failure === ACCESS_DENIED)
                ? 'Could not isolate the failing Infisical secret within the lookup limit.'
                : missing
                  ? UNAVAILABLE_INFISICAL_SECRET
                  : failure
            )
          }
        }
        continue
      }
      const parsed = TemplateRows.safeParse(parseJson(result.stdout))
      const rows = parsed.success ? parsed.data : undefined
      if (rows?.length !== keys.length || rows.some(([key], index) => key !== keys[index])) {
        return INVALID_INFISICAL_RESPONSE
      }
      for (const [key, value, hidden] of rows) {
        for (const alias of aliasesByKey.get(key) ?? []) {
          if (hidden || isUnavailableInfisicalValue(value)) {
            errors.set(alias, UNAVAILABLE_INFISICAL_SECRET)
          } else {
            resolved.set(alias, value)
          }
        }
      }
    }
  }
  return undefined
}
