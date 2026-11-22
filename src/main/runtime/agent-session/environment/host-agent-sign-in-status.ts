import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../shared/agent-accounts/managed-account-types'
import type {
  HostAgentSignInAgent,
  HostAgentSignInEntry,
  HostAgentSignInReport
} from '../../../../shared/host-agent-sign-in-status'
import { parseClaudeAuthStatusReport } from '../../../claude/claude-auth-status-report'
import { buildLocalPreflightEnv } from '../../../ipc/preflight/preflight-local-env'
import {
  execLocalPreflightCommandOrThrow,
  findRunnableLocalCommand,
  type LocalCommandProbe
} from '../../../ipc/preflight/preflight-command-exec'

// Why: clients ask on open and after a sign-in; one minute keeps reopened views from respawning CLIs.
const REPORT_TTL_MS = 60_000
const STATUS_TIMEOUT_MS = 10_000

type AgentStatusCommandResult = {
  exitCode: number | null
  output: string
  timedOut: boolean
}

export type HostAgentSignInStatusDeps = {
  findCommand: (command: string) => Promise<LocalCommandProbe>
  runStatus: (
    binary: string,
    args: string[],
    env?: NodeJS.ProcessEnv
  ) => Promise<AgentStatusCommandResult>
  /** The CODEX_HOME launches here use when a host Orca account is selected; null otherwise. */
  codexLaunchHome?: () => string | null
  /** This host's Orca account roster; null where it has none. */
  readAccounts: () => Promise<{
    claude: ClaudeRateLimitAccountsState
    codex: CodexRateLimitAccountsState
  } | null>
  now: () => number
}

type Accounts = NonNullable<Awaited<ReturnType<HostAgentSignInStatusDeps['readAccounts']>>>

const STATUS_ARGS: Record<HostAgentSignInAgent, string[]> = {
  claude: ['auth', 'status', '--json'],
  codex: ['login', 'status']
}

export function hostSelection(state: {
  activeAccountId: string | null
  activeAccountIdsByRuntime?: { host: string | null }
}): string | null {
  return state.activeAccountIdsByRuntime?.host ?? state.activeAccountId
}

/** Where launches here keep this agent's login: a selected Orca account's own folder, or null
 *  for the CLI's default. `signedOut` when that folder is known to hold no login. */
function launchLogin(
  agent: HostAgentSignInAgent,
  accounts: Accounts | null,
  codexLaunchHome: (() => string | null) | undefined
): { env: NodeJS.ProcessEnv } | 'signedOut' | null {
  if (agent === 'claude') {
    const id = accounts ? hostSelection(accounts.claude) : null
    const account = accounts?.claude.accounts.find((entry) => entry.id === id)
    if (!account || account.runsOnSystemDefault) {
      return null
    }
    if (account.needsSignIn || !account.home) {
      return 'signedOut'
    }
    return { env: { CLAUDE_CONFIG_DIR: account.home } }
  }
  const home = codexLaunchHome?.() ?? null
  return home ? { env: { CODEX_HOME: home } } : null
}

/** The env override that points the agent's CLI at the login launches here use. */
export function agentLaunchLoginEnv(
  agent: HostAgentSignInAgent,
  accounts: Accounts | null,
  codexLaunchHome: (() => string | null) | undefined
): NodeJS.ProcessEnv | null {
  const login = launchLogin(agent, accounts, codexLaunchHome)
  return login && login !== 'signedOut' ? login.env : null
}

export function classifyAgentStatusOutput(
  agent: HostAgentSignInAgent,
  result: AgentStatusCommandResult
): HostAgentSignInEntry {
  if (result.timedOut) {
    return { agent, state: 'unknown' }
  }
  if (agent === 'claude') {
    // Signed out exits 1 with the same JSON report.
    const report = parseClaudeAuthStatusReport(result.output)
    if (report?.loggedIn === true) {
      const apiKey = report.authMethod === 'api_key' || report.apiKeySource !== undefined
      return { agent, state: 'signedIn', method: apiKey ? 'apiKey' : 'cliLogin' }
    }
    return { agent, state: report?.loggedIn === false ? 'signedOut' : 'unknown' }
  }
  // Codex prints its verdict to stderr on some versions; the exit code is the contract.
  if (result.exitCode === 0) {
    return {
      agent,
      state: 'signedIn',
      method: /api key/i.test(result.output) ? 'apiKey' : 'cliLogin'
    }
  }
  return { agent, state: /not logged in/i.test(result.output) ? 'signedOut' : 'unknown' }
}

/** Checks, on this host, whether each agent CLI would start signed in. Results are cached and
 *  concurrent asks share one check, so opening many views never fans out CLI spawns. */
export class HostAgentSignInStatusChecker {
  private report: HostAgentSignInReport | null = null
  private inFlight: Promise<HostAgentSignInReport> | null = null
  private queuedForce: Promise<HostAgentSignInReport> | null = null

  constructor(private readonly deps: HostAgentSignInStatusDeps) {}

  read(force = false): Promise<HostAgentSignInReport> {
    if (this.inFlight) {
      if (!force) {
        return this.inFlight
      }
      // Why: a check begun before a sign-in finished can't answer a forced recheck after it.
      this.queuedForce ??= this.inFlight
        .catch(() => undefined)
        .then(() => {
          this.queuedForce = null
          return this.start()
        })
      return this.queuedForce
    }
    const cached = this.report
    if (!force && cached && this.deps.now() - cached.checkedAt < REPORT_TTL_MS) {
      return Promise.resolve(cached)
    }
    return this.start()
  }

  private start(): Promise<HostAgentSignInReport> {
    const run = this.check().finally(() => {
      if (this.inFlight === run) {
        this.inFlight = null
      }
    })
    this.inFlight = run
    return run
  }

  private async check(): Promise<HostAgentSignInReport> {
    let accounts: Accounts | null = null
    try {
      accounts = await this.deps.readAccounts()
    } catch {
      // An unreadable roster leaves the CLI's own login to decide.
    }
    const agents = await Promise.all(
      (['claude', 'codex'] as const).map((agent) => this.checkAgent(agent, accounts))
    )
    const report = { checkedAt: this.deps.now(), agents }
    this.report = report
    return report
  }

  private async checkAgent(
    agent: HostAgentSignInAgent,
    accounts: Accounts | null
  ): Promise<HostAgentSignInEntry> {
    const probe = await this.deps.findCommand(agent)
    if (probe.status === 'absent') {
      return { agent, state: 'notInstalled' }
    }
    if (probe.status !== 'available') {
      return { agent, state: 'unknown' }
    }
    const login = launchLogin(agent, accounts, this.deps.codexLaunchHome)
    if (login === 'signedOut') {
      return { agent, state: 'signedOut' }
    }
    try {
      const entry = classifyAgentStatusOutput(
        agent,
        await this.deps.runStatus(probe.binary, STATUS_ARGS[agent], login?.env)
      )
      return login && entry.state === 'signedIn' && entry.method !== 'apiKey'
        ? { ...entry, method: 'orcaAccount' }
        : entry
    } catch {
      return { agent, state: 'unknown' }
    }
  }
}

function errorField(error: unknown, field: string): unknown {
  return typeof error === 'object' && error !== null
    ? Object.getOwnPropertyDescriptor(error, field)?.value
    : undefined
}

/** Runs a status verb; its output is classified here and never leaves the host. */
async function runAgentStatusCommand(
  binary: string,
  args: string[],
  env?: NodeJS.ProcessEnv
): Promise<AgentStatusCommandResult> {
  try {
    const { stdout, stderr } = await execLocalPreflightCommandOrThrow(binary, args, {
      timeoutMs: STATUS_TIMEOUT_MS,
      ...(env ? { env: { ...(buildLocalPreflightEnv() ?? process.env), ...env } } : {})
    })
    return { exitCode: 0, output: `${stdout}\n${stderr}`, timedOut: false }
  } catch (error) {
    const code = errorField(error, 'code')
    const stdout = errorField(error, 'stdout')
    const stderr = errorField(error, 'stderr')
    return {
      // Why: a throw carrying code 0 is truncated output, never a clean exit.
      exitCode: typeof code === 'number' && code !== 0 ? code : null,
      output: `${typeof stdout === 'string' ? stdout : ''}\n${typeof stderr === 'string' ? stderr : ''}`,
      timedOut: code === 'ETIMEDOUT' || errorField(error, 'killed') === true
    }
  }
}

const LOGOUT_ARGS: Record<HostAgentSignInAgent, string[]> = {
  claude: ['auth', 'logout'],
  codex: ['logout']
}

/** Runs the agent's own logout against the login launches here use; the CLI clears it itself. */
export async function runAgentLogoutCommand(
  agent: HostAgentSignInAgent,
  env?: NodeJS.ProcessEnv | null
): Promise<void> {
  const name = agent === 'claude' ? 'Claude' : 'Codex'
  const probe = await findRunnableLocalCommand(agent)
  if (probe.status !== 'available') {
    throw new Error(`${name} is not installed on this host.`)
  }
  const result = await runAgentStatusCommand(probe.binary, LOGOUT_ARGS[agent], env ?? undefined)
  if (result.exitCode !== 0) {
    throw new Error(`${name} could not sign out on this host.`)
  }
}

export function createHostAgentSignInStatusChecker(
  readAccounts: HostAgentSignInStatusDeps['readAccounts'],
  codexLaunchHome: () => string | null
): HostAgentSignInStatusChecker {
  return new HostAgentSignInStatusChecker({
    findCommand: findRunnableLocalCommand,
    runStatus: runAgentStatusCommand,
    readAccounts,
    codexLaunchHome,
    now: Date.now
  })
}
