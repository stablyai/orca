import { prepareWorktreeModelStartupInputs } from './runtime-worktree-model-startup'
import { isWslShellName } from '../../../../shared/shell/launch/local-windows-terminal-runtime'
import type { SessionOptionValue } from '../../../../shared/native-chat/input/native-chat-session-options'
import { agentStartedTelemetry } from '../../../agent-launch/agent-started-telemetry'
import type { AgentLaunchPreferences } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { WorktreeStartupLaunch } from '../../../../shared/worktree/creation/launch-types'
import { repoIsRemote } from '../../../../shared/agent-launch/startup/agent-launch-remote'
import { getRepoSshConnectionId } from '../../../../shared/execution-host/execution-host'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import {
  isTuiAgentEnabled,
  pickTuiAgent
} from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { resolveAgentStartupPlanInputs } from '../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import type { resolveStartupAgentLaunchRuntime } from '../../terminal/launch/agent-launch-scope-runtime'
import {
  buildAgentDraftLaunchPlan,
  buildAgentStartupPlan
} from '../../../../shared/agent-launch/startup/tui-agent-startup'
import { resolveDoubaoWorkerAdapterModule } from '../../../agent-launch/doubao-worker-adapter-module'
import { planStartupWithPromptCandidate } from '../../../../shared/agent-launch/startup/startup-line-prompt-carry'
import {
  launchHostProvesAgentInFront,
  nameLocalTypedLineShell
} from '../../terminal/launch/agent-launch-typed-line-shell'
import { detectAgentsOnHost } from '../../../preflight/workspace-agent-detection'
import { agentCommandOverrideDetectionOptions } from '../../../preflight/installed-agent-detection'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeManagedWorktreeCreateArgs } from '../creation/runtime-managed-worktree-create-types'

export type WorktreeStartupDraftPaste = { agent: TuiAgent; content: string }
export type WorktreeStartupFollowup = { agent: TuiAgent; prompt: string }

/** Require agent_started attribution on every host-built fresh launch. */
type AttributedWorktreeStartupLaunch = WorktreeStartupLaunch & {
  telemetry: NonNullable<WorktreeStartupLaunch['telemetry']>
}

type StartupEnvironment = {
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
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
  /** A named custom agent's own command; it replaces the agent's Settings command for this launch. */
  launchCommand?: string
  /** Caller-supplied telemetry attribution, validated leniently at the host boundary. */
  launchSource?: string
}

/** Choose requested, default or execution-host-detected agent; null means no agent. */
export async function resolveWorktreeStartupDraftAgent(
  environment: Pick<StartupEnvironment, 'repo' | 'settings'> & { requestedAgent?: TuiAgent }
): Promise<TuiAgent | null> {
  const { repo, settings } = environment
  const preferredAgent = environment.requestedAgent ?? settings.defaultTuiAgent
  // Blank explicitly requests a shell; linked drafts must not auto-pick an agent.
  if (preferredAgent === 'blank') {
    return null
  }
  if (isTuiAgent(preferredAgent) && isTuiAgentEnabled(preferredAgent, settings.disabledTuiAgents)) {
    return preferredAgent
  }
  let detected: string[] = []
  // Detect on the execution host; raw connectionId misses executionHostId-only SSH repos.
  const sshConnectionId = getRepoSshConnectionId(repo)
  try {
    // Sparse launch environments may lack host detection dependencies.
    // Disabled agents cannot be picked here, so background detection never probes them (#34635).
    detected = await detectAgentsOnHost(
      sshConnectionId ? { kind: 'ssh', connectionId: sshConnectionId } : { kind: 'local' },
      {
        disabledTuiAgents: settings.disabledTuiAgents,
        ...agentCommandOverrideDetectionOptions(settings.agentCmdOverrides)
      }
    )
  } catch {
    detected = []
  }
  return pickTuiAgent(null, detected.filter(isTuiAgent), settings.disabledTuiAgents)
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
    ...(environment.launchCommand ? { launchCommand: environment.launchCommand } : {}),
    ...(agent === (environment.originalAgent ?? environment.requestedAgent)
      ? {
          ...(environment.agentArgs !== undefined ? { agentArgs: environment.agentArgs } : {}),
          sessionOptions: environment.sessionOptions
        }
      : {})
  })
  const prepared = await prepareWorktreeModelStartupInputs({
    inputs: resolvedInputs,
    cwd: repo.path,
    isWsl: !(launchRuntime instanceof Error) && isWslShellName(launchRuntime.pty.shellOverride)
  })
  const launchArgs = prepared.inputs
  const telemetry = agentStartedTelemetry(agent, environment.launchSource)
  // The adapter file ships with this desktop app: a remote (SSH) host has no such path, so the
  // plan must fail closed there rather than embed a desktop-only path in the launch command.
  // A WSL launch runs Linux node inside the guest, where the Windows adapter cannot load either.
  const isWsl = !(launchRuntime instanceof Error) && isWslShellName(launchRuntime.pty.shellOverride)
  const workerAdapterModulePath =
    repoIsRemote(repo) || isWsl ? null : resolveDoubaoWorkerAdapterModule()
  const draftPlan = prepared.launchConfig
    ? null
    : buildAgentDraftLaunchPlan({
        ...launchArgs,
        draft: content,
        workerAdapterModulePath
      })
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
        telemetry
      },
      launchRuntime
    }
  }
  const startupPlan = buildAgentStartupPlan({
    ...launchArgs,
    prompt: '',
    allowEmptyPromptLaunch: true,
    workerAdapterModulePath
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
    ) => Parameters<typeof buildAgentStartupPlan>[0]['sessionOptions'] | undefined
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
    ...(environment.launchCommand ? { launchCommand: environment.launchCommand } : {}),
    ...(environment.agentArgs !== undefined ? { agentArgs: environment.agentArgs } : {}),
    ...(environment.extraAgentArgs ? { extraAgentArgs: environment.extraAgentArgs } : {}),
    ...(environment.suppressStartupUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
    sessionOptions:
      environment.sessionOptions ?? environment.toSessionOptions(environment.launchPreferences)
  })
  const isWsl = !(launchRuntime instanceof Error) && isWslShellName(launchRuntime.pty.shellOverride)
  const prepared = await prepareWorktreeModelStartupInputs({
    inputs: resolvedInputs,
    cwd: repo.path,
    isWsl
  })
  const prompt = environment.prompt ?? ''
  // Env-carrier adapter (doubao) resolution lives on the Node side; prompt-carry rebuilds below
  // inherit it through the inputs spread. A remote worktree keeps it null for the same reason:
  // the adapter file exists only where this app is installed.
  const planInputs = {
    ...prepared.inputs,
    // A WSL guest runs Linux node, which cannot load the Windows desktop adapter.
    workerAdapterModulePath: repoIsRemote(repo) || isWsl ? null : resolveDoubaoWorkerAdapterModule()
  }
  let startupPlan: ReturnType<typeof buildAgentStartupPlan>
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
    startupPlan = buildAgentStartupPlan({ ...planInputs, prompt, allowEmptyPromptLaunch: true })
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
      agentArgs?: string | null
      sessionOptions?: Readonly<Record<string, SessionOptionValue>>
      extraAgentArgs?: string
      suppressStartupUpdatePrompt?: boolean
      launchCommand?: string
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
    ...(args.startupAgentArgs !== undefined ? { agentArgs: args.startupAgentArgs } : {}),
    ...(args.startupSessionOptions ? { sessionOptions: args.startupSessionOptions } : {}),
    ...(args.startupExtraAgentArgs ? { extraAgentArgs: args.startupExtraAgentArgs } : {}),
    ...(args.startupSuppressUpdatePrompt ? { suppressStartupUpdatePrompt: true } : {}),
    ...(args.startupLaunchCommand ? { launchCommand: args.startupLaunchCommand } : {}),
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
