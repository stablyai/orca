import { access, constants, lstat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import {
  buildWindowsCmdShimCommandLine,
  isCmdInterpretedProgram,
  quoteWindowsArgumentLikeLibuv
} from '@orca/process-host/windows-command-line'
import { resolveWindowsCmdShimAsync } from '@orca/process-host/windows-cmd-shim-resolution'
import type { AgentSessionAccountKind } from '../../shared/agent-session/failures/agent-session-availability'
import {
  type AgentSessionAccountHome,
  requireLegacyAgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  agentSessionSetupFor,
  agentSessionSignInEnv,
  agentSessionSignInProgramArgs
} from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { AGENT_SIGN_IN_ERRORS } from '../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import { resolveWithAsyncCliFsReads } from '../../shared/shell/command-resolution/cli-fs-reads'
import { overlayEnvironmentVariables } from '../../shared/shell/launch/environment-overlay'
import { nativeChatShellEnvironmentPolicy } from '../../shared/native-chat/settings/native-chat-shell-environment'
import type { PtyProgramLaunch } from '../../shared/terminal/pty/launch/pty-program-launch'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
import { claudeConfigDirEnvPatch } from '../claude/structured/launch/claude-config-dir-pin'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeProfileMissing } from '../claude-accounts/profiles/routing/claude-profile-launch-errors'
import { getSystemCodexHomePath } from '../codex/configuration/homes/codex-home-paths'
import {
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentCommandSettings } from '../native-chat/agent-launch/structured-agent-command-resolution'
import { resolveProviderExecPath } from '../provider-process/provider-exec-path'
import { resolveStructuredCodexAccountKind } from '../runtime/agent-session/environment/structured-agent-account-home'
import { structuredAgentSettingsEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { structuredAgentBaseEnvironment } from '../runtime/agent-session/environment/structured-agent-shell-environment'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { LaunchEnvironmentSettings } from '../runtime/agent-session/launch/structured-agent-launch-support'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  installedManagedAgentCommand,
  isManagedAgentCli,
  reportManagedAgentUse,
  withoutManagedAgentUseReports
} from '../managed-agent-cli/managed-agent-cli-registry'
import type { SignInPreparation } from './sign-in-preparation'
import { signInHostShellEnvironment } from './sign-in-shell-environment'

export type AgentSignInSettings = LaunchEnvironmentSettings &
  StructuredAgentCommandSettings &
  Partial<
    Pick<
      GlobalSettings,
      'codexManagedAccounts' | 'activeCodexManagedAccountId' | 'activeCodexManagedAccountIdsByRuntime'
    >
  >

export type AgentSignInRecipe = {
  program: PtyProgramLaunch
  /** The files the pane runs (the program, and a shim's script), for whoever tracks their use. */
  launchedPaths: string[]
  env: Record<string, string>
  envToDelete: string[]
  /** The account the login lands in, so a second click on the same one reveals its tab. */
  accountIdentity: string
}

export type AgentSignInRecipeInput = {
  agent: string
  account: AgentSessionAccountKind | undefined
  remote: boolean
  settings: AgentSignInSettings
  /** Chat's read of the agent's current account home; it starts no program. */
  resolveAccountHome: (agent: string) => Promise<AgentSessionAccountHome>
  operation: SignInPreparation
}

const CLAUDE_INJECTED_CONFIG_DIR = 'ORCA_CLAUDE_INJECTED_CONFIG_DIR'
const CLAUDE_USER_CONFIG_DIR = 'ORCA_CLAUDE_USER_CONFIG_DIR'
const CLAUDE_PROFILE_POINTER = 'ORCA_CLAUDE_PROFILE_POINTER'

function unsupported(): Error {
  return new Error(AGENT_SIGN_IN_ERRORS.unsupported)
}

/** The base env and per-agent overlay a chat launch of `agent` starts from. */
function chatLaunchEnvironment(
  agent: string,
  shellEnv: NodeJS.ProcessEnv,
  settings: AgentSignInSettings
): Record<string, string> {
  return overlayEnvironmentVariables(
    structuredAgentBaseEnvironment({ shellEnv, policy: nativeChatShellEnvironmentPolicy(settings) }),
    structuredAgentSettingsEnv(agent, settings),
    process.platform
  )
}

function isMissingProgram(command: string): boolean {
  return !isAbsolute(command)
}

/** Chat's program for `agent` from `env`, its lookups read asynchronously; refreshed once on a miss
 *  as chat refreshes, with the same shell-env rules. */
async function resolveChatProgram(
  agent: string,
  settings: AgentSignInSettings,
  operation: SignInPreparation
): Promise<{ command: string; prefixArgs: string[]; env: Record<string, string> }> {
  const chatProgram = structuredAgentRuntimeMetadata(agent)?.chatProgram
  if (!chatProgram) {
    throw unsupported()
  }
  const resolveFrom = async (shellEnv: NodeJS.ProcessEnv) => {
    const env = chatLaunchEnvironment(agent, shellEnv, settings)
    const { command, prefixArgs } = await resolveWithAsyncCliFsReads(
      () => withoutManagedAgentUseReports(() => chatProgram.resolve(env, settings)),
      operation.signal
    )
    if (isManagedAgentCli(agent) && command === installedManagedAgentCommand(agent)) {
      reportManagedAgentUse(agent)
    }
    return { command, prefixArgs, env }
  }
  const askedAt = Date.now()
  const click: { captured?: NodeJS.ProcessEnv } = {}
  try {
    const first = await resolveFrom(await signInHostShellEnvironment(operation, undefined, click))
    if (!isMissingProgram(first.command)) {
      return first
    }
  } catch (error) {
    if (
      !isAgentSessionPreSpawnError(error) ||
      (error.reason !== 'agentCommandNotRunnable' && error.reason !== 'cliMissing')
    ) {
      throw error
    }
  }
  const again = await resolveFrom(await signInHostShellEnvironment(operation, { askedAt }, click))
  if (isMissingProgram(again.command)) {
    // Sign-in runs an exact file; a bare name would leave the choice to a PATH search.
    throw new AgentSessionPreSpawnError(`${again.command} isn't installed on this computer`, {
      reason: 'cliMissing'
    })
  }
  return again
}

async function accountHomePath(
  input: AgentSignInRecipeInput,
  agent: string
): Promise<string> {
  return requireLegacyAgentSessionAccountHome(await trackedAccountHome(input, agent)).path
}

/** The account read, charged to the preparation until it settles even if the click gives up. */
function trackedAccountHome(
  input: AgentSignInRecipeInput,
  agent: string
): Promise<AgentSessionAccountHome> {
  const read = input.resolveAccountHome(agent)
  input.operation.track(read.then(() => undefined, () => undefined))
  return waitForPromiseWithSignal(read, input.operation.signal)
}

/** The account the login signs in, applied last: explicit managed pins that profile, explicit
 *  System takes the System route, unset follows chat. Returns the env, deletions and identity. */
async function applyAccount(
  input: AgentSignInRecipeInput,
  agent: string,
  env: Record<string, string>
): Promise<{ env: Record<string, string>; envToDelete: string[]; identity: string }> {
  const { account } = input
  if (agent === 'claude') {
    if (account === 'managed') {
      // Pinned even when System covers it: this click is for that profile's own login.
      const profile = getClaudeProfileRouter()?.selectedProfile()
      const stats = profile ? await lstat(profile.home).catch(() => null) : null
      if (!profile || !stats?.isDirectory()) {
        throw claudeProfileMissing()
      }
      return { env: { ...env, CLAUDE_CONFIG_DIR: profile.home }, envToDelete: [], identity: profile.home }
    }
    if (account === 'system') {
      const next = { ...env }
      const injected = next[CLAUDE_INJECTED_CONFIG_DIR]
      if (injected && next.CLAUDE_CONFIG_DIR === injected) {
        const user = next[CLAUDE_USER_CONFIG_DIR]
        if (user) {
          next.CLAUDE_CONFIG_DIR = user
        } else {
          delete next.CLAUDE_CONFIG_DIR
        }
      }
      delete next[CLAUDE_INJECTED_CONFIG_DIR]
      delete next[CLAUDE_PROFILE_POINTER]
      const envToDelete = [CLAUDE_INJECTED_CONFIG_DIR, CLAUDE_PROFILE_POINTER]
      if (next.CLAUDE_CONFIG_DIR === undefined) {
        envToDelete.push('CLAUDE_CONFIG_DIR')
      }
      return { env: next, envToDelete, identity: next.CLAUDE_CONFIG_DIR ?? 'claude-default' }
    }
    const home = await accountHomePath(input, agent)
    const pinned = { ...env, ...claudeConfigDirEnvPatch(home, { env }) }
    return { env: pinned, envToDelete: [], identity: home }
  }
  if (agent === 'codex') {
    const home = await accountHomePath(input, agent)
    // System is the host's own Codex home; a managed selection or inherited override isn't it.
    const codexHome =
      account === 'system' && resolveStructuredCodexAccountKind(home, input.settings) !== 'system'
        ? getSystemCodexHomePath()
        : home
    return { env: { ...env, CODEX_HOME: codexHome }, envToDelete: [], identity: codexHome }
  }
  if (agent === 'pi') {
    const home = await accountHomePath(input, agent)
    return { env: { ...env, PI_CODING_AGENT_DIR: home }, envToDelete: [], identity: home }
  }
  const spec = acpLaunchSpecFor(agent)
  if (!spec) {
    throw unsupported()
  }
  // agy's own login lands in agy's own home; Orca's homes keep their own sign-in.
  if (agent === 'antigravity') {
    return { env, envToDelete: [], identity: 'antigravity-system' }
  }
  const home = await trackedAccountHome(input, agent)
  const pinned = spec.account.environment(home, env)
  const envToDelete = spec.scrubEnvironment?.(pinned, process.env) ?? []
  return {
    env: pinned,
    envToDelete,
    identity: 'path' in home ? home.path : JSON.stringify(home)
  }
}

/** The PTY program: exact exec on POSIX (no PATH search, no ENOEXEC shell), Windows spawn rules. */
async function exactProgram(
  command: string,
  args: string[],
  env: Record<string, string>,
  operation: SignInPreparation
): Promise<{ program: PtyProgramLaunch; launchedPaths: string[]; env: Record<string, string> }> {
  if (process.platform !== 'win32') {
    const helper = resolveProviderExecPath()
    // The packaged helper execve()s the file itself; without it sign-in can't promise that.
    if (!(await access(helper, constants.X_OK).then(() => true, () => false))) {
      throw unsupported()
    }
    operation.signal.throwIfAborted()
    return {
      program: { file: helper, args: ['--exec-exact', '--', command, ...args] },
      launchedPaths: [command],
      env
    }
  }
  const lower = command.toLowerCase()
  if (lower.endsWith('.ps1')) {
    throw unsupported()
  }
  if (isCmdInterpretedProgram(command)) {
    const shim = await resolveWindowsCmdShimAsync(command, env, operation.signal)
    if (shim) {
      const argv = [...shim.prefixArgs, ...args]
      return {
        program: { file: shim.program, args: argv.map(quoteWindowsArgumentLikeLibuv).join(' ') },
        launchedPaths: [shim.program, ...shim.prefixArgs.slice(0, 1)],
        env: shim.env ? { ...env, ...definedEnv(shim.env) } : env
      }
    }
    const comSpec = env.ComSpec ?? process.env.ComSpec ?? 'cmd.exe'
    return {
      program: { file: comSpec, args: buildWindowsCmdShimCommandLine(command, args) },
      launchedPaths: [comSpec, command],
      env
    }
  }
  return {
    program: { file: command, args: args.map(quoteWindowsArgumentLikeLibuv).join(' ') },
    launchedPaths: [command],
    env
  }
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return defined
}

/** Exactly the program and account env a native chat of `agent` launches, with only the login
 *  words from the setup table after it. No chat mode flags, probes, tool grants or scratch state. */
export async function prepareAgentSignInRecipe(
  input: AgentSignInRecipeInput
): Promise<AgentSignInRecipe> {
  const entry = agentSessionSetupFor(input.agent)
  const loginArgs = agentSessionSignInProgramArgs(input.agent, {
    ...(input.account ? { account: input.account } : {}),
    remote: input.remote
  })
  if (!entry || !loginArgs) {
    throw unsupported()
  }
  const agent = entry.agent
  const resolved = await resolveChatProgram(agent, input.settings, input.operation)
  const account = await applyAccount(input, agent, resolved.env)
  input.operation.signal.throwIfAborted()
  const env = { ...account.env, ...agentSessionSignInEnv(agent) }
  const launch = await exactProgram(
    resolved.command,
    [...resolved.prefixArgs, ...loginArgs],
    env,
    input.operation
  )
  return {
    program: launch.program,
    launchedPaths: launch.launchedPaths,
    env: launch.env,
    envToDelete: account.envToDelete,
    accountIdentity: `${agent}\0${account.identity}`
  }
}
