import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { allowedAgentPermission } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { agentArgsSetPermission } from '#shared/agent-launch/permissions/agent-permission-args'
import { permissionEnvNameMatches } from '#shared/agent-launch/permissions/agent-permission-env'
import {
  agentPermissionEnv,
  hasTypedAgentPermission,
  readLaunchPermissionChoice,
  type AgentPermissionChoice
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { YOLO_TUI_AGENT_ENV } from '#shared/agent-launch/permissions/tui-agent-permissions'
import {
  detectSequencedSetupAgentGateShell,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
import type { AgentStartupShell } from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import {
  resolveHostStartupPermissionCwdAsync,
  resolveScopedAgentPermissionOnHost
} from '../../../agent-launch/resolve-scoped-agent-permission'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'
import {
  quotedPermissionFlagsForChoice,
  rewriteCommandPermission,
  stripTailRecipes
} from './spawn-scoped-permission-rewrite'

function resolveSpawnRepoMetadata(
  store: PtySpawnLaunchOptionsInput['store'],
  worktreeId: string | undefined
): { projectId?: string; projectRootPath?: string; projectName?: string } {
  if (!store || !worktreeId || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return {}
  }
  const physical = physicalWorkspaceOf(worktreeId)
  const bare = isWorktreeHostIdentity(physical) ? getWorktreeIdFromHostIdentity(physical) : physical
  const scope = parseWorkspaceKey(bare)
  if (scope?.type === 'folder') {
    return {}
  }
  const rawWorktreeId = scope?.type === 'worktree' ? scope.worktreeId : bare
  const repoId = splitWorktreeIdForFilesystem(rawWorktreeId)?.repoId
  if (!repoId) {
    return {}
  }
  const repo = store.getRepo?.(repoId)
  return {
    projectId: repo?.id ?? repoId,
    ...(repo?.path ? { projectRootPath: repo.path } : {}),
    ...(repo?.displayName ? { projectName: repo.displayName } : {})
  }
}

function applyScopedPermissionEnv(
  agent: TuiAgent,
  env: Record<string, string>,
  targetChoice: AgentPermissionChoice,
  platform: NodeJS.Platform,
  userAuthoredEnv?: Readonly<Record<string, string>>
): void {
  const ownKeys = Object.keys(userAuthoredEnv ?? {})
  const isUserAuthored = (key: string): boolean =>
    ownKeys.some((ownKey) => permissionEnvNameMatches(ownKey, key, platform))
  const fullAccessEnvKeys = Object.keys(YOLO_TUI_AGENT_ENV[agent] ?? {})
  for (const existingKey of Object.keys(env)) {
    if (
      !isUserAuthored(existingKey) &&
      fullAccessEnvKeys.some((grant) => permissionEnvNameMatches(existingKey, grant, platform))
    ) {
      delete env[existingKey]
    }
  }
  for (const [name, value] of Object.entries(agentPermissionEnv(agent, targetChoice))) {
    if (!isUserAuthored(name)) {
      env[name] = value
    }
  }
}

function hasScopedFolderRules(settings: GlobalSettings | undefined): settings is GlobalSettings {
  return Boolean(
    settings &&
    hasTypedAgentPermission(settings) &&
    Object.keys(settings.agentPermissionFolders ?? {}).length > 0
  )
}

function reconcileScopedLaunchConfig(
  agent: TuiAgent,
  launchConfig: SleepingAgentLaunchConfig,
  targetChoice: AgentPermissionChoice,
  shell: AgentStartupShell,
  platform: NodeJS.Platform,
  commandOverride: string | undefined,
  userAuthoredEnv: Readonly<Record<string, string>> | undefined
): SleepingAgentLaunchConfig {
  const cleanedArgs = stripTailRecipes(agent, launchConfig.agentArgs, shell)
  const quotedFlags =
    targetChoice === 'own' ? '' : quotedPermissionFlagsForChoice(agent, targetChoice, shell)
  const nextAgentArgs = quotedFlags
    ? cleanedArgs
      ? `${quotedFlags} ${cleanedArgs}`
      : quotedFlags
    : cleanedArgs
  const nextAgentCommand = launchConfig.agentCommand
    ? rewriteCommandPermission(
        agent,
        launchConfig.agentCommand,
        targetChoice,
        shell,
        commandOverride
      )
    : undefined
  const nextAgentEnv = { ...launchConfig.agentEnv }
  applyScopedPermissionEnv(agent, nextAgentEnv, targetChoice, platform, userAuthoredEnv)
  const { explicitPermission: _dropped, ...rest } = launchConfig
  return {
    ...rest,
    agentArgs: nextAgentArgs,
    agentEnv: nextAgentEnv,
    ...(nextAgentCommand ? { agentCommand: nextAgentCommand } : {})
  }
}

function preserveExplicitPermissionOnLaunchConfig(
  launchConfig: SleepingAgentLaunchConfig | undefined,
  isExplicit: boolean
): SleepingAgentLaunchConfig | undefined {
  return isExplicit && launchConfig ? { ...launchConfig, explicitPermission: true } : launchConfig
}

/**
 * Reconciles inherited terminal launch permissions against canonical host `realpath` folder rules
 * before Claude root handling and PTY spawn so symlinked, renderer-planned, or restored launches
 * cannot bypass host folder policies. Explicit per-launch permission choices (persisted via
 * `launchConfig.explicitPermission`), user-authored permission flags in `agentDefaultArgs` /
 * per-launch `agentArgs` / `extraAgentArgs`, and `agentCmdOverrides` permission flags under `own`
 * retain priority and are preserved.
 */
export async function applyScopedPermissionToLaunch(
  input: Pick<
    PtySpawnLaunchOptionsInput,
    | 'args'
    | 'cwd'
    | 'codexRuntime'
    | 'preAdoptedStablePane'
    | 'getSettings'
    | 'store'
    | 'launchSessionOptions'
    | 'authoredAgentArgs'
    | 'extraAgentArgs'
  > & { launchConfig?: SleepingAgentLaunchConfig },
  launch: {
    launchAgent: TuiAgent | undefined
    command: string | undefined
    env: Record<string, string>
  },
  shell: AgentStartupShell
): Promise<{ command: string | undefined; launchConfig: SleepingAgentLaunchConfig | undefined }> {
  const agent = launch.launchAgent
  const baseLaunchConfig = input.launchConfig ?? input.args.launchConfig
  const hasSequencedCommand = Boolean(launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV])
  if (
    !agent ||
    input.args.connectionId ||
    input.preAdoptedStablePane ||
    !input.cwd ||
    (!launch.command && !hasSequencedCommand)
  ) {
    return { command: launch.command, launchConfig: baseLaunchConfig }
  }
  const isResume = Boolean(input.args.resumeProviderSession)
  const hasExplicitSessionPermission =
    readLaunchPermissionChoice(input.launchSessionOptions) !== undefined
  const hasPerLaunchAuthoredPermission =
    !isResume &&
    (agentArgsSetPermission(agent, input.authoredAgentArgs) ||
      agentArgsSetPermission(agent, input.extraAgentArgs))
  const explicitLaunchConfig = preserveExplicitPermissionOnLaunchConfig(
    baseLaunchConfig,
    hasExplicitSessionPermission || hasPerLaunchAuthoredPermission
  )
  if (
    hasExplicitSessionPermission ||
    hasPerLaunchAuthoredPermission ||
    (isResume && baseLaunchConfig?.explicitPermission === true)
  ) {
    return { command: launch.command, launchConfig: explicitLaunchConfig }
  }

  const settings = input.getSettings?.()
  if (!hasScopedFolderRules(settings)) {
    return { command: launch.command, launchConfig: explicitLaunchConfig }
  }
  if (
    !isResume &&
    input.authoredAgentArgs === undefined &&
    agentArgsSetPermission(agent, settings.agentDefaultArgs?.[agent])
  ) {
    return { command: launch.command, launchConfig: baseLaunchConfig }
  }

  const platform: NodeJS.Platform = input.codexRuntime === 'wsl' ? 'linux' : process.platform
  const effectiveCwd = isResume
    ? await resolveHostStartupPermissionCwdAsync(input.cwd, input.args.resumeProviderSession?.cwd)
    : input.cwd
  const repoScope = resolveSpawnRepoMetadata(input.store, input.args.worktreeId)
  const resolved = await resolveScopedAgentPermissionOnHost(agent, settings, {
    ...repoScope,
    cwd: effectiveCwd,
    platform
  })
  const targetChoice = allowedAgentPermission(resolved.choice)
  // Restores never silently widen a recorded session to full-access.
  if (isResume && targetChoice === 'full-access') {
    return { command: launch.command, launchConfig: baseLaunchConfig }
  }

  const commandOverride = settings.agentCmdOverrides?.[agent]
  const sequenced = launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  const setupGateShell =
    sequenced && launch.command ? detectSequencedSetupAgentGateShell(launch.command) : null
  const nextCommand =
    launch.command && !setupGateShell
      ? rewriteCommandPermission(agent, launch.command, targetChoice, shell, commandOverride)
      : launch.command

  applyScopedPermissionEnv(
    agent,
    launch.env,
    targetChoice,
    platform,
    settings.agentDefaultEnv?.[agent]
  )
  const effectiveShell: AgentStartupShell = setupGateShell ?? shell
  if (sequenced) {
    // Windows setup gates always execute ORCA_SEQUENCED_STARTUP_COMMAND via PowerShell 5.1.
    launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = rewriteCommandPermission(
      agent,
      sequenced,
      targetChoice,
      effectiveShell,
      commandOverride
    )
  }
  const nextLaunchConfig = baseLaunchConfig
    ? reconcileScopedLaunchConfig(
        agent,
        baseLaunchConfig,
        targetChoice,
        effectiveShell,
        platform,
        commandOverride,
        settings.agentDefaultEnv?.[agent]
      )
    : undefined
  return { command: nextCommand, launchConfig: nextLaunchConfig }
}
