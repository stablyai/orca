import { isTuiAgentEnabled } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { resolveWorktreeStartupDraftAgent } from './runtime-worktree-draft-agent'
export { resolveWorktreeStartupDraftAgent } from './runtime-worktree-draft-agent'
import {
  prepareWorktreeModelStartupInputs,
  type WorktreeModelStartupEnvironment
} from './runtime-worktree-model-startup'
import { withAntigravityAgentViewOnStart } from '../../../antigravity/orca-home/antigravity-cli-settings'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import { agentStartedTelemetry } from '../../../agent-launch/agent-started-telemetry'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import { repoIsRemote } from '../../../../shared/agent-launch/startup/agent-launch-remote'
import { resolveAgentStartupPlanInputs } from '../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { resolveStartupAgentLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import * as startup from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { planStartupWithPromptCandidate } from '../../../../shared/agent-launch/startup/startup-line-prompt-carry'
import {
  launchHostProvesAgentInFront,
  nameLocalTypedLineShell
} from '../../terminal/launch/agent-launch-typed-line-shell'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'

export type WorktreeStartupDraftPaste = { agent: TuiAgent; content: string }
export type WorktreeStartupFollowup = {
  agent: TuiAgent
  prompt: string
  beforePaste?: (ptyId: string) => Promise<string | undefined>
}

/** Require agent_started attribution on every host-built fresh launch. */
type AttributedWorktreeStartupLaunch = WorktreeStartupLaunch & {
  telemetry: NonNullable<WorktreeStartupLaunch['telemetry']>
}

type StartupEnvironment = WorktreeModelStartupEnvironment & {
  settings: ReturnType<RuntimeStore['getSettings']>
  /** Resolve the execution host's quoting/spawn fact, or the repair error that refuses startup. */
  getLaunchRuntime: (agent: TuiAgent) => ReturnType<typeof resolveStartupAgentLaunchRuntime>
  /** Replaces the configured arguments for this launch; `null` means none. */
  agentArgs?: string | null
  /** An automation's saved extras, merged over the launch's arguments. */
  sessionOptions?: Readonly<Record<string, SessionOptionValue>>
  extraAgentArgs?: string
  /** Orca, not a user, types into this agent once it starts. */
  suppressStartupUpdatePrompt?: boolean
  /** Caller-supplied telemetry attribution, validated leniently at the host boundary. */
  launchSource?: string
}

export async function buildWorktreeStartupForDraft(
  environment: StartupEnvironment & {
    draft: string
    requestedAgent?: TuiAgent
    originalAgent?: TuiAgent
  }
): Promise<{
  agent: TuiAgent
  startup: AttributedWorktreeStartupLaunch
  draftPaste?: WorktreeStartupDraftPaste
  launchRuntime: AgentLaunchRuntime | Error
} | null> {
  const content = environment.draft.trim()
  if (!content) {
    return null
  }
  const { repo, settings } = environment
  const agent = await resolveWorktreeStartupDraftAgent(environment)
  if (!agent) {
    return null
  }

  const { platform, shell, launchRuntime } = environment.getLaunchRuntime(agent)
  const resolvedInputs = resolveAgentStartupPlanInputs({
    agent,
    settings,
    platform,
    shell,
    isRemote: repoIsRemote(repo),
    ...(agent === (environment.originalAgent ?? environment.requestedAgent)
      ? {
          ...(environment.agentArgs !== undefined ? { agentArgs: environment.agentArgs } : {}),
          sessionOptions: environment.sessionOptions
        }
      : {})
  })
  const prepared = await prepareWorktreeModelStartupInputs(
    await withAntigravityAgentViewOnStart(resolvedInputs),
    launchRuntime,
    environment
  )
  const launchArgs = prepared.inputs
  const telemetry = agentStartedTelemetry(agent, environment.launchSource)
  const draftPlan = prepared.launchConfig
    ? null
    : startup.buildAgentDraftLaunchPlan({ ...launchArgs, draft: content })
  if (draftPlan) {
    return {
      agent,
      startup: {
        command: draftPlan.launchCommand,
        launchConfig: draftPlan.launchConfig,
        ...(draftPlan.startupCommandDelivery
          ? { startupCommandDelivery: draftPlan.startupCommandDelivery }
          : {}),
        ...(draftPlan.env ? { env: draftPlan.env } : {}),
        ...(draftPlan.sessionOptions ? { sessionOptions: draftPlan.sessionOptions } : {}),
        telemetry
      },
      launchRuntime
    }
  }
  const startupPlan = startup.buildAgentStartupPlan({
    ...launchArgs,
    prompt: '',
    allowEmptyPromptLaunch: true,
    pastesPromptAfterStart: true
  })
  if (!startupPlan) {
    return null
  }
  return {
    agent,
    startup: {
      command: startupPlan.launchCommand,
      launchConfig: prepared.launchConfig ?? startupPlan.launchConfig,
      ...(startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
        : {}),
      ...(startupPlan.env ? { env: startupPlan.env } : {}),
      ...(startupPlan.sessionOptions ? { sessionOptions: startupPlan.sessionOptions } : {}),
      telemetry
    },
    draftPaste: { agent, content },
    launchRuntime
  }
}

export async function buildWorktreeStartupForAgent(
  environment: StartupEnvironment & {
    agent: TuiAgent
    prompt?: string
    launchPreferences?: AgentLaunchPreferences
    toSessionOptions: (
      preferences?: AgentLaunchPreferences
    ) => Parameters<typeof startup.buildAgentStartupPlan>[0]['sessionOptions'] | undefined
    /** Caller delivers any uncarried prompt; report typed-line carry. Absent preserves CLI behavior. */
    onPromptCarry?: (carried: boolean) => void
    /** Plan the full line at any size; onPromptCarry still reports a prompt the plan moved after startup. */
    forceLine?: true
  }
): Promise<{
  agent: TuiAgent
  startup: AttributedWorktreeStartupLaunch
  followup?: WorktreeStartupFollowup
  launchRuntime: AgentLaunchRuntime | Error
}> {
  const { agent, repo, settings } = environment
  if (!isTuiAgentEnabled(agent, settings.disabledTuiAgents)) {
    throw new Error('Selected agent is disabled. Choose an enabled agent before creating.')
  }
  const { platform, shell, launchRuntime } = environment.getLaunchRuntime(agent)
  const resolvedInputs = resolveAgentStartupPlanInputs({
    agent,
    settings,
    platform,
    shell,
    isRemote: repoIsRemote(repo),
    ...(environment.agentArgs !== undefined ? { agentArgs: environment.agentArgs } : {}),
    ...(environment.extraAgentArgs ? { extraAgentArgs: environment.extraAgentArgs } : {}),
    ...(environment.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
    sessionOptions:
      environment.sessionOptions ?? environment.toSessionOptions(environment.launchPreferences),
    listedEfforts: environment.launchPreferences?.listedEfforts
  })
  const prepared = await prepareWorktreeModelStartupInputs(
    await withAntigravityAgentViewOnStart(resolvedInputs),
    launchRuntime,
    environment
  )
  const planInputs = prepared.inputs
  const prompt = environment.prompt ?? ''
  let startupPlan: ReturnType<typeof startup.buildAgentStartupPlan>
  if (environment.onPromptCarry && !environment.forceLine) {
    const offered = planStartupWithPromptCandidate(planInputs, prompt, {
      shellName: nameLocalTypedLineShell({
        isRemote: repoIsRemote(repo),
        ...(!(launchRuntime instanceof Error) && launchRuntime.pty.shellOverride
          ? { shellOverride: launchRuntime.pty.shellOverride }
          : {})
      }),
      provesAgentInFront: launchHostProvesAgentInFront({
        isRemote: repoIsRemote(repo),
        launchPlatform: platform
      })
    })
    startupPlan = offered.plan
    if (startupPlan && prompt.trim()) {
      environment.onPromptCarry(offered.promptCarried)
    }
  } else {
    startupPlan = startup.buildAgentStartupPlan({
      ...planInputs,
      prompt,
      allowEmptyPromptLaunch: true
    })
    if (startupPlan && prompt.trim()) {
      environment.onPromptCarry?.(startupPlan.followupPrompt === null)
    }
  }
  if (!startupPlan) {
    throw new Error(`Could not build launch command for ${agent}.`)
  }
  return {
    agent,
    startup: {
      command: startupPlan.launchCommand,
      launchConfig: prepared.launchConfig ?? startupPlan.launchConfig,
      ...(startupPlan.startupCommandDelivery
        ? { startupCommandDelivery: startupPlan.startupCommandDelivery }
        : {}),
      ...(startupPlan.env ? { env: startupPlan.env } : {}),
      ...(startupPlan.sessionOptions ? { sessionOptions: startupPlan.sessionOptions } : {}),
      telemetry: agentStartedTelemetry(agent, environment.launchSource)
    },
    launchRuntime,
    // A carry-reporting caller delivers the uncarried prompt itself and observes the result.
    ...(startupPlan.followupPrompt && !environment.onPromptCarry
      ? {
          followup: { agent, prompt: startupPlan.followupPrompt }
        }
      : {})
  }
}

export async function resolveWorktreeCreateAgentStartup(
  args: Omit<RuntimeManagedWorktreeCreateArgs, 'repoSelector' | 'name'>,
  build: (
    agent: TuiAgent,
    prompt: string | undefined,
    preferences: AgentLaunchPreferences | undefined,
    inputs: {
      accountEnv?: Readonly<Record<string, string>>
      startupCwd?: string
      signal?: AbortSignal
      agentArgs?: string | null
      sessionOptions?: Readonly<Record<string, SessionOptionValue>>
      extraAgentArgs?: string
      suppressStartupUpdatePrompt?: boolean
      launchSource?: string
      onPromptCarry?: (carried: boolean) => void
      forceLine?: true
    }
  ) =>
    | Promise<{
        agent: TuiAgent
        startup: WorktreeStartupLaunch
        followup?: WorktreeStartupFollowup
        launchRuntime: AgentLaunchRuntime | Error
      }>
    | {
        agent: TuiAgent
        startup: WorktreeStartupLaunch
        followup?: WorktreeStartupFollowup
        launchRuntime: AgentLaunchRuntime | Error
      }
) {
  if (args.startup || !args.startupAgent) {
    return null
  }
  const built = await build(args.startupAgent, args.startupPrompt, args.startupLaunchPreferences, {
    ...(args.startupAccountEnv ? { accountEnv: args.startupAccountEnv } : {}),
    ...(args.startupCwd ? { startupCwd: args.startupCwd } : {}),
    ...(args.signal ? { signal: args.signal } : {}),
    ...(args.startupAgentArgs !== undefined ? { agentArgs: args.startupAgentArgs } : {}),
    ...(args.startupSessionOptions ? { sessionOptions: args.startupSessionOptions } : {}),
    ...(args.startupExtraAgentArgs ? { extraAgentArgs: args.startupExtraAgentArgs } : {}),
    ...(args.startupSuppressUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
    ...(args.startupLaunchSource ? { launchSource: args.startupLaunchSource } : {}),
    ...(args.onStartupPromptCarry ? { onPromptCarry: args.onStartupPromptCarry } : {}),
    ...(args.startupPromptCarry === 'force-line' ? { forceLine: true as const } : {})
  })
  return args.startupAccountEnv
    ? {
        ...built,
        startup: { ...built.startup, env: { ...built.startup.env, ...args.startupAccountEnv } }
      }
    : built
}
