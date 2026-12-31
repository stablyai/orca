import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  InfisicalHostAuthSelectionSchema,
  type InfisicalAuthVerify
} from '#shared/project/secrets/infisical-secret-schema'
import type { InfisicalConnectionResult } from '#shared/project/secrets/project-secret-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { unsealProjectSecretStringAsync } from './project-secret-sealing'
import { verifyInfisicalMachine } from './infisical-machine-http'
import {
  cliSessionEnvironment,
  profileDomain,
  sessionIdentity
} from './infisical-cli-session-provider'
import {
  findInfisicalCli,
  machineCliEnvironment,
  isInfisicalMachineAccessToken,
  INFISICAL_QUERY_TIMEOUT_MS,
  trustedInfisicalDomain
} from './infisical-secret-provider'

const US = 'https://app.infisical.com'
const EU = 'https://eu.infisical.com'

export function infisicalEnvironmentMachine() {
  const domain = trustedInfisicalDomain(process.env.INFISICAL_DOMAIN ?? US)
  const token =
    process.env.INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN?.trim() || process.env.INFISICAL_TOKEN
  return { domain, token: validMachineToken(token) ? token : undefined }
}

function validMachineToken(token: string | undefined): token is string {
  return Boolean(token && /^[!-~]{1,8192}$/.test(token) && !token.startsWith('st.'))
}

export function trustedMachineDomain(value: string): string | undefined {
  const domain = trustedInfisicalDomain(value)
  const hostDomain = infisicalEnvironmentMachine().domain
  return domain &&
    (domain === US ||
      domain === 'https://us.infisical.com' ||
      domain === EU ||
      domain === hostDomain)
    ? domain
    : undefined
}

export const InfisicalStoredMachine = lazyZodSchema(() =>
  z.discriminatedUnion('source', [
    z.object({ source: z.literal('none') }),
    z.object({ source: z.literal('environment'), domain: z.string() }),
    z.object({ source: z.literal('stored'), domain: z.string(), sealed: z.string() })
  ])
)

type Machine = z.output<typeof InfisicalStoredMachine>
export type MachineChange = Extract<
  z.output<typeof InfisicalAuthVerify>['connection'],
  { mode: 'machine' }
>['change']

export async function machineCredential(
  machine: Machine | undefined,
  change: MachineChange = { action: 'keep' }
): Promise<{ domain?: string; token?: string }> {
  if (change.action === 'replace') {
    return { domain: trustedMachineDomain(change.domain), token: change.token }
  }
  if (change.action === 'remove' || (change.action === 'keep' && machine?.source === 'none')) {
    return {}
  }
  if (change.action === 'keep' && machine?.source === 'stored') {
    const domain = trustedMachineDomain(machine.domain)
    if (!domain) {
      return {}
    }
    const sealed = await unsealProjectSecretStringAsync(machine.sealed)
    const prefix = `${domain}\n`
    if (!sealed.startsWith(prefix)) {
      throw new Error('Unusable Infisical credential')
    }
    return { domain, token: sealed.slice(prefix.length) }
  }
  const legacy = infisicalEnvironmentMachine()
  if (
    change.action === 'keep' &&
    machine?.source === 'environment' &&
    legacy.domain !== machine.domain
  ) {
    return {}
  }
  return legacy
}

export async function verifyMachine(
  machine: Machine | undefined,
  change: MachineChange,
  signal?: AbortSignal
) {
  try {
    const { domain, token } = await machineCredential(machine, change)
    if (change.action === 'replace' && !domain) {
      return { status: 'domain-untrusted' as const }
    }
    if (!domain || !token) {
      return { status: 'token-required' as const }
    }
    const environmentBacked =
      change.action === 'environment' || (change.action === 'keep' && machine?.source !== 'stored')
    return await verifyInfisicalConnection(
      { mode: 'machine', domain, token, environmentBacked },
      signal
    )
  } catch {
    return { status: 'vault-unavailable' as const }
  }
}

type Connection =
  | { mode: 'cli-session'; profile?: string; listProfiles?: true }
  | { mode: 'machine'; domain: string; token: string; environmentBacked?: boolean }

const LoginStatus = lazyZodSchema(() =>
  z.object({
    sessions: z.array(
      z.object({
        principalType: z.string(),
        status: z.string(),
        domain: z.string(),
        verification: z.object({ state: z.string() })
      })
    )
  })
)

function parseStatus(stdout: string) {
  try {
    const parsed = LoginStatus.safeParse(JSON.parse(stdout))
    return parsed.success && parsed.data.sessions.length === 1 ? parsed.data.sessions[0] : undefined
  } catch {
    return undefined
  }
}

function safeProfile(value: string): string | undefined {
  const parsed = InfisicalHostAuthSelectionSchema.safeParse({ mode: 'cli-session', profile: value })
  return parsed.success && parsed.data.mode === 'cli-session' ? parsed.data.profile : undefined
}

function profileNames(stdout: string): string[] {
  const [header, ...rows] = stdout.split(/\r?\n/)
  if (
    !/^CURRENT +NAME +EMAIL +ORGANIZATION +SESSION +DOMAIN +DIRECTORY SCOPES\s*$/.test(header ?? '')
  ) {
    return []
  }
  const names = new Set<string>()
  for (const row of rows) {
    const name = safeProfile(/^ *(?:\* +)?([^ ]+) {2,}/.exec(row)?.[1] ?? '')
    if (name) {
      names.add(name)
    }
    if (names.size >= 100) {
      break
    }
  }
  return [...names]
}

function userConnectionFailure(stderr: string): InfisicalConnectionResult['status'] {
  if (/keyring|\bvault\b|credential store|secret service/i.test(stderr)) {
    return 'vault-unavailable'
  }
  if (/network error|connection refused|no such host|i\/o timeout/i.test(stderr)) {
    return 'network'
  }
  if (/unknown command|unknown flag/i.test(stderr)) {
    return 'unavailable'
  }
  return 'session-required'
}

export async function verifyInfisicalConnection(
  connection: Connection,
  callerSignal?: AbortSignal
): Promise<InfisicalConnectionResult> {
  const timeout = AbortSignal.timeout(INFISICAL_QUERY_TIMEOUT_MS)
  const signal = callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout
  if (connection.mode === 'machine') {
    if (!isInfisicalMachineAccessToken(connection.token)) {
      return { status: 'token-rejected' }
    }
    if (!trustedMachineDomain(connection.domain)) {
      return { status: 'domain-untrusted' }
    }
    if (!connection.environmentBacked) {
      return verifyInfisicalMachine(connection.domain, connection.token, signal)
    }
  }
  let cwd: string | undefined
  try {
    cwd = await mkdtemp(path.join(tmpdir(), 'orca-infisical-verify-'))
    const env =
      connection.mode === 'machine'
        ? { ...machineCliEnvironment(cwd), INFISICAL_TOKEN: connection.token }
        : cliSessionEnvironment(cwd)
    const cli = await waitForPromiseWithSignal(findInfisicalCli(env), signal)
    if (!cli) {
      return { status: 'cli-missing' }
    }
    const run = async (args: string[]) => {
      signal.throwIfAborted()
      const result = await runProcess({
        program: cli.program,
        args: [
          ...cli.prefixArgs,
          ...args,
          '--silent',
          '--telemetry=false',
          '--log-destination=stderr',
          '--log-format=plain'
        ],
        env,
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
        timeoutMs: INFISICAL_QUERY_TIMEOUT_MS,
        killOnOutputLimit: true
      })
      signal.throwIfAborted()
      if (result.timedOut || result.outputTruncated) {
        throw new Error('incomplete')
      }
      return result
    }
    if (connection.mode === 'cli-session') {
      return await verifyUserConnection(connection, run)
    }
    const result = await run(['login', 'status', '--json', `--domain=${connection.domain}`])
    const session = parseStatus(result.stdout)
    if (
      session?.principalType !== 'machine-identity' ||
      trustedInfisicalDomain(session.domain) !== connection.domain
    ) {
      return { status: 'token-rejected' }
    }
    return {
      status:
        session.verification.state === 'unknown'
          ? 'network'
          : result.code === 0 &&
              session.status === 'authenticated' &&
              session.verification.state === 'verified'
            ? 'verified'
            : 'token-rejected'
    }
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { status: 'cli-missing' }
    }
    return { status: timeout.aborted ? 'network' : 'unavailable' }
  } finally {
    if (cwd) {
      await rm(cwd, { force: true, recursive: true }).catch(() => {})
    }
  }
}

async function verifyUserConnection(
  connection: Extract<Connection, { mode: 'cli-session' }>,
  run: (args: string[]) => ReturnType<typeof runProcess>
): Promise<InfisicalConnectionResult> {
  const profiles = connection.listProfiles
    ? profileNames((await run(['profile', 'list'])).stdout)
    : undefined
  const known = connection.profile ? undefined : await run(['profile', 'current', '--plain'])
  const profile =
    connection.profile ?? (known?.code === 0 ? safeProfile(known.stdout.trim()) : undefined)
  if (!profile) {
    return { status: userConnectionFailure(known?.stderr ?? ''), profiles }
  }
  const details = await run(['profile', 'current', `--profile=${profile}`])
  const domain = details.code === 0 ? profileDomain(details.stdout, profile) : undefined
  const pinned = process.env.INFISICAL_DOMAIN
  if (!domain) {
    return { status: userConnectionFailure(details.stderr), profile, profiles }
  }
  if (pinned !== undefined && trustedInfisicalDomain(pinned) !== domain) {
    return { status: 'domain-untrusted', profile, profiles }
  }
  const status = await run([
    'login',
    'status',
    '--json',
    `--profile=${profile}`,
    `--domain=${domain}`
  ])
  const session = parseStatus(status.stdout)
  const base = { profile, profiles }
  if (status.code === 0 && sessionIdentity(status.stdout, profile, domain)) {
    return { ...base, status: 'verified' }
  }
  if (session?.principalType === 'user' && session.verification.state === 'unknown') {
    return { ...base, status: 'network' }
  }
  return { ...base, status: userConnectionFailure(status.stderr) }
}
