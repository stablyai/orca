import { homedir } from 'node:os'
import { resolveClaudeDefaultHome } from '../../../claude-accounts/profiles/claude-profile-paths'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { claudeConfigDirEnvPatch } from './claude-config-dir-pin'
import { checkClaudeTarget } from './claude-launch-account'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { readClaudeAuthSources } from '../../../rate-limits/providers/claude/claude-non-subscription-auth'
import { readClaudeStructuredSessionSettings } from './claude-structured-session-acquisition-options'
import {
  claudeInitializationAuthError,
  claudeNoLoginStartFailure
} from '../startup/claude-structured-init-proof'
import {
  claudeAccountAuthOverridden,
  claudeStartupAccountOverridden
} from '../startup/claude-external-auth'
import type { ClaudeNamingGeneration } from '../../conversation-naming/claude-naming-generation'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AgentSessionAcquisitionExitUnprovenError } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import {
  AgentSessionAcquisitionRefusal,
  AgentSessionPreSpawnError,
  launchAccountFencedError,
  launchPreparationFailure
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  agentSessionAccountHome,
  agentSessionAccountHomesEqual
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'
import type { StructuredAgentSessionAcquireInput } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { stopAgentSessionProviderRoot } from '../../../native-chat/agent-session-wire/termination/structured-agent-session-provider-exit-proof'
import { withAgentSessionCreatePhase } from '../../../observability/agent-session-instrumentation'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-resolution'
import {
  CLAUDE_APPLY_FLAG_SETTINGS_CONTROL,
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  CLAUDE_EFFORT_FLAG
} from '../../cli-capabilities/claude-cli-flag-support'
import {
  claudeStructuredSpawnOptions,
  type ClaudeStructuredSpawnOptions
} from './claude-structured-spawn-options'
import {
  cancelClaudeAcquisitionAttempt,
  type ClaudeAcquisitionAttempt,
  type ClaudeAcquisitionRegistry,
  type ClaudeAcquireCallbacks,
  type ClaudeSession,
  type ClaudeSessionExit,
  type ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import {
  claudeCloseReport,
  closeClaudePublishedSessionForDeps
} from '../lifecycle/claude-structured-session-close'

export async function claudeUsesHostCredentials(
  home: string,
  env: Record<string, string>
): Promise<boolean> {
  if (claudeAccountAuthOverridden(env)) {
    return false
  }
  const { user, managed, hasKey } = await readClaudeAuthSources(home, env)
  return (
    !hasKey && !claudeAccountAuthOverridden(user.env) && !claudeAccountAuthOverridden(managed.env)
  )
}

export async function verifyClaudeTargetAuth(
  connection: Pick<ClaudeSession['connection'], 'initializationResult' | 'getSettings'>,
  proof: Pick<ClaudeSession['initialization']['proof'], 'seen'>,
  timeoutMs: number | undefined,
  launch: Pick<ClaudeStructuredLaunch, 'resumeAccount' | 'accountRecipe'>
): Promise<void> {
  const chat = launch.resumeAccount
  if (chat && !chat.current()) {
    throw launchAccountFencedError()
  }
  if (chat?.selected) {
    return
  }
  const initialization = await connection.initializationResult()
  const authError = claudeInitializationAuthError(initialization, 'managed')
  if (authError) {
    throw claudeNoLoginStartFailure(authError)
  }
  const settings = await readClaudeStructuredSessionSettings(connection, timeoutMs)
  if (chat && launch.accountRecipe) {
    await checkClaudeTarget(chat, chat.router, launch.accountRecipe)
  }
  if (claudeStartupAccountOverridden(initialization, settings, proof.seen())) {
    throw new AgentSessionAcquisitionRefusal(
      'Claude account overridden',
      'managedAccountEnvOverride'
    )
  }
}

export type ClaudeAcquisitionLaunch = ClaudeStructuredLaunch & {
  savedOptions: Omit<ClaudeStructuredSpawnOptions, 'sdkOptions'>
}

export async function resolveClaudeAcquisitionLaunch(args: {
  input: StructuredAgentSessionAcquireInput
  deps: ClaudeStructuredSessionAdapterDeps
  sessions: Map<string, ClaudeSession>
  acquisitions: ClaudeAcquisitionRegistry
  exits: Map<string, ClaudeSessionExit>
  callbacks: ClaudeAcquireCallbacks
  previous: ClaudeAcquisitionAttempt | undefined
  attempt: ClaudeAcquisitionAttempt
  naming?: ClaudeNamingGeneration
}): Promise<ClaudeAcquisitionLaunch> {
  const { input, deps, sessions, acquisitions, exits, callbacks, previous, attempt } = args
  const sessionId = input.identity.sessionId
  return withAgentSessionCreatePhase('auth_settle', input.recordPhase, async () => {
    if (
      previous &&
      claudeCloseReport(
        previous.connection,
        await cancelClaudeAcquisitionAttempt(previous),
        new Error(`claude acquisition for session ${sessionId} could not be stopped`)
      ) instanceof AgentSessionAcquisitionExitUnprovenError
    ) {
      acquisitions.restoreIfCurrent(sessionId, attempt, previous)
      throw new AgentSessionAcquisitionExitUnprovenError(
        new Error(`claude acquisition for session ${sessionId} could not be stopped`)
      )
    }
    acquisitions.assertCurrent(sessionId, attempt)
    let resumeSession = sessions.get(sessionId)
    const closed = await stopAgentSessionProviderRoot(() =>
      closeClaudePublishedSessionForDeps(sessions, sessionId, {
        ...deps,
        ...(callbacks.trackBackgroundWrite
          ? { trackBackgroundWrite: callbacks.trackBackgroundWrite }
          : {})
      })
    )
    if (!closed) {
      throw new AgentSessionAcquisitionExitUnprovenError(
        new Error(`claude session ${sessionId} could not be stopped`)
      )
    }
    const retainedExit = exits.get(sessionId)
    if (retainedExit) {
      const firstProof = retainedExit.closePromise ? await retainedExit.closePromise : false
      const proven = firstProof || (await retainedExit.connection.close().catch(() => false))
      const cleanupError = claudeCloseReport(retainedExit.connection, proven, retainedExit.error)
      if (cleanupError instanceof AgentSessionAcquisitionExitUnprovenError) {
        throw cleanupError
      }
      // Settle the old child before reusing its durable resume identity.
      await callbacks.settleExit(sessionId, retainedExit)
      resumeSession ??= retainedExit.session
    }
    acquisitions.assertCurrent(sessionId, attempt)
    const launchIdentity = resumeSession
      ? {
          ...input.identity,
          providerHandle: claudeProviderHandle(
            resumeSession.providerSessionId,
            resumeSession.turnEndLeafUuid
          )
        }
      : input.identity
    const requested = input.targetAccount
    if (requested && !requested.current()) {
      throw launchAccountFencedError()
    }
    const launch = await deps
      .resolveLaunch({
        identity: launchIdentity,
        resumeAccount: input.resumeAccount,
        spawnToken: input.spawnToken,
        targetAccount: requested,
        accountFence: input.accountFence,
        ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
      })
      .catch((error: unknown) => {
        throw launchPreparationFailure(error)
      })
    acquisitions.assertCurrent(sessionId, attempt)
    const chat = launch.resumeAccount
    const target = requested ?? (chat?.selected ? undefined : chat)
    const fence =
      input.accountFence ??
      (chat?.selected ? agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, chat.home()) : undefined)
    if (chat?.selected) {
      const prepare = launch.beforeSpawn
      launch.beforeSpawn = async (cwd, env) => {
        await prepare?.(cwd, env)
        if (!chat.current()) {
          throw launchAccountFencedError()
        }
      }
    }
    // A replayed start launches only on the account its replay was allowed for: an account chosen
    // since then gets no cold start on that allowance, and nothing spawns.
    if (
      fence &&
      !agentSessionAccountHomesEqual(
        agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, launch.claudeConfigDir),
        fence
      )
    ) {
      throw launchAccountFencedError()
    }
    // Saved effort waits out the version probe: a guess fails an old CLI's launch or defers effort.
    const effortFlag =
      input.options?.effort === undefined
        ? 'unknown'
        : await launch.cliFlag(CLAUDE_EFFORT_FLAG, CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS)
    const flagSettingsControl = await launch.cliFlag(
      CLAUDE_APPLY_FLAG_SETTINGS_CONTROL,
      CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
      false
    )
    acquisitions.assertCurrent(sessionId, attempt)
    const { sdkOptions, ...savedOptions } = claudeStructuredSpawnOptions({
      launch,
      saved: input.options,
      effortFlag,
      flagSettingsControl
    })
    // Each suggestion is a model request only this launch option stops, so no reader leaves it out.
    if (!callbacks.promptSuggestionsRead?.(sessionId)) {
      delete sdkOptions.promptSuggestions
    }
    if (target) {
      const recipe = launch.accountRecipe
      if (!recipe || recipe.home !== launch.claudeConfigDir) {
        throw launchAccountFencedError()
      }
      const configDir = recipe.route === 'managed' ? recipe.home : recipe.configDir
      const check = async (env: Record<string, string>, expectedDir: string | null) => {
        const hostCredentials = await claudeUsesHostCredentials(recipe.home, env)
        await checkClaudeTarget(target, getClaudeProfileRouter(), recipe)
        input.signal?.throwIfAborted()
        acquisitions.assertCurrent(sessionId, attempt)
        if (
          !target.current() ||
          (readEnvironmentVariable(env, 'CLAUDE_CONFIG_DIR') ?? null) !== expectedDir
        ) {
          throw launchAccountFencedError()
        }
        if (target.accountId !== null && configDir === null) {
          const home = readEnvironmentVariable(
            env,
            process.platform === 'win32' ? 'USERPROFILE' : 'HOME'
          )
          if (expectedDir !== null || resolveClaudeDefaultHome(home || homedir()) !== recipe.home) {
            throw launchAccountFencedError()
          }
        }
        if (launch.configuredProgram || !hostCredentials) {
          throw new AgentSessionPreSpawnError(new Error('Claude account overridden'), {
            reason: 'managedAccountEnvOverride'
          })
        }
      }
      await check(launch.env ?? {}, configDir)
      const spawnDir =
        configDir ??
        claudeConfigDirEnvPatch(recipe.home, { env: launch.env }).CLAUDE_CONFIG_DIR ??
        null
      const beforeSpawn = launch.beforeSpawn
      launch.beforeSpawn = async (cwd, env) => {
        await check(env, spawnDir)
        if (beforeSpawn) {
          const override = await beforeSpawn(cwd, env)
          await check(env, spawnDir)
          return override
        }
      }
    }
    return {
      ...launch,
      options: sdkOptions,
      savedOptions: { ...savedOptions, cliFlag: launch.cliFlag, flagSettingsControl }
    }
  })
}
