import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '#shared/agent-launch/catalog/tui-agent-config'
import { withoutFullAccessCommand } from '#shared/agent-launch/permissions/agent-full-access-args'
import { allowedAgentPermission } from '#shared/agent-launch/permissions/agent-full-access-policy'
import {
  agentArgsSetPermission,
  analyzeAgentChoiceWords
} from '#shared/agent-launch/permissions/agent-permission-args'
import { permissionEnvNameMatches } from '#shared/agent-launch/permissions/agent-permission-env'
import {
  AGENT_PERMISSION_CHOICES,
  agentPermissionArgs,
  agentPermissionEnv,
  hasTypedAgentPermission,
  readLaunchPermissionChoice,
  type AgentPermissionChoice
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import { YOLO_TUI_AGENT_ENV } from '#shared/agent-launch/permissions/tui-agent-permissions'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken
} from '#shared/agent-launch/startup/agent-executable-args'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV } from '#shared/agent-launch/startup/setup-agent-sequencing'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { physicalWorkspaceOf } from '#shared/workspace/identity/person-workspace-key'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '#shared/worktree/host-qualified-identity'
import { splitWorktreeIdForFilesystem } from '#shared/worktree/id'
import { resolveScopedAgentPermissionOnHost } from '../../../agent-launch/resolve-scoped-agent-permission'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnLaunchOptionsInput } from './spawn-options-assembly'

type TokenRange = readonly [start: number, end: number]

function recipeTokensForAgent(agent: TuiAgent): readonly (readonly string[])[] {
  const recipes: (readonly string[])[] = []
  for (const choice of AGENT_PERMISSION_CHOICES) {
    if (choice === 'own') {
      continue
    }
    const raw = agentPermissionArgs(agent, choice)
    if (!raw) {
      continue
    }
    const parsed = tokenizeStartupCommand(raw, 'posix')
    if (parsed.ok && parsed.tokens.length > 0) {
      recipes.push(parsed.tokens)
    }
  }
  return recipes.sort((left, right) => right.length - left.length)
}

function cutTokenRanges(
  text: string,
  spans: readonly { start: number; end: number }[],
  ranges: readonly TokenRange[]
): string {
  let kept = ''
  let from = 0
  for (const [start, end] of ranges) {
    kept += text.slice(from, spans[start]!.start).trimEnd()
    from = spans[end - 1]!.end
  }
  return from === 0 ? text : (kept + text.slice(from)).trim()
}

function stripOrcaPermissionRecipes(
  agent: TuiAgent,
  command: string,
  shell: AgentStartupShell
): string {
  const withoutFullAccess = withoutFullAccessCommand(agent, command, shell)
  const parsed = tokenizeStartupCommand(withoutFullAccess, shell)
  if (!parsed.ok) {
    return withoutFullAccess
  }
  const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  const executable = findAgentExecutableIndex(parsed.tokens, shell, (token) =>
    isAgentExecutableToken(token, names)
  )
  if (executable === -1) {
    return withoutFullAccess
  }
  const recipes = recipeTokensForAgent(agent)
  if (recipes.length === 0) {
    return withoutFullAccess
  }
  const afterExec = parsed.tokens.slice(executable + 1)
  const { roles } = analyzeAgentChoiceWords(agent, afterExec)
  const ranges: TokenRange[] = []
  for (let index = 0; index < afterExec.length; index += 1) {
    if (roles[index]?.startsWith('value:')) {
      continue
    }
    if (afterExec[index] === '--') {
      break
    }
    const matched = recipes.find(
      (recipe) =>
        index + recipe.length <= afterExec.length &&
        recipe.every((word, offset) => afterExec[index + offset] === word)
    )
    if (matched) {
      ranges.push([executable + 1 + index, executable + 1 + index + matched.length])
      index += matched.length - 1
    }
  }
  return cutTokenRanges(withoutFullAccess, parsed.spans, ranges)
}

function rewriteCommandPermission(
  agent: TuiAgent,
  command: string,
  targetChoice: AgentPermissionChoice,
  shell: AgentStartupShell
): string {
  const stripped = stripOrcaPermissionRecipes(agent, command, shell)
  const targetRaw = agentPermissionArgs(agent, targetChoice)
  if (!targetRaw) {
    return stripped
  }
  const parsedTarget = tokenizeStartupCommand(targetRaw, 'posix')
  if (!parsedTarget.ok || parsedTarget.tokens.length === 0) {
    return stripped
  }
  const parsed = tokenizeStartupCommand(stripped, shell)
  if (!parsed.ok) {
    return stripped
  }
  const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  const executable = findAgentExecutableIndex(parsed.tokens, shell, (token) =>
    isAgentExecutableToken(token, names)
  )
  if (executable === -1) {
    return stripped
  }
  const insertPos = parsed.spans[executable]!.end
  const quotedFlags = parsedTarget.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
  return `${stripped.slice(0, insertPos)} ${quotedFlags}${stripped.slice(insertPos)}`
}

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

/**
 * Reconciles inherited terminal launch permissions against canonical host `realpath` folder rules
 * before PTY spawn so symlinked or renderer-planned launches cannot bypass host folder policies.
 * Explicit per-launch permission choices and user-authored permission flags in `agentDefaultArgs`
 * retain priority and are never rewritten.
 */
export async function applyScopedPermissionToSpawn(
  input: Pick<
    PtySpawnLaunchOptionsInput,
    | 'args'
    | 'cwd'
    | 'codexRuntime'
    | 'preAdoptedStablePane'
    | 'getSettings'
    | 'store'
    | 'launchSessionOptions'
  >,
  spawnOptions: PtySpawnOptions,
  shell: AgentStartupShell,
  extraEnv?: Record<string, string>
): Promise<void> {
  const agent = spawnOptions.launchAgent
  const hasSequencedCommand = Boolean(
    spawnOptions.env?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] ||
    extraEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  )
  if (
    !agent ||
    input.args.connectionId ||
    input.preAdoptedStablePane ||
    input.args.resumeProviderSession ||
    !input.cwd ||
    (!spawnOptions.command && !hasSequencedCommand)
  ) {
    return
  }
  const settings = input.getSettings?.()
  if (!hasScopedFolderRules(settings)) {
    return
  }
  if (readLaunchPermissionChoice(input.launchSessionOptions) !== undefined) {
    return
  }
  if (agentArgsSetPermission(agent, settings.agentDefaultArgs?.[agent])) {
    return
  }

  const platform: NodeJS.Platform = input.codexRuntime === 'wsl' ? 'linux' : process.platform
  const repoScope = resolveSpawnRepoMetadata(input.store, input.args.worktreeId)
  const resolved = await resolveScopedAgentPermissionOnHost(agent, settings, {
    ...repoScope,
    cwd: input.cwd,
    platform
  })
  const targetChoice = allowedAgentPermission(resolved.choice)
  if (spawnOptions.command) {
    spawnOptions.command = rewriteCommandPermission(
      agent,
      spawnOptions.command,
      targetChoice,
      shell
    )
  }

  const userAuthoredEnv = settings.agentDefaultEnv?.[agent]
  const envTargets = [
    ...(spawnOptions.env ? [spawnOptions.env] : []),
    ...(extraEnv && extraEnv !== spawnOptions.env ? [extraEnv] : [])
  ]
  for (const env of envTargets) {
    applyScopedPermissionEnv(agent, env, targetChoice, platform, userAuthoredEnv)
    const sequenced = env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
    if (sequenced) {
      env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = rewriteCommandPermission(
        agent,
        sequenced,
        targetChoice,
        shell
      )
    }
  }
}
