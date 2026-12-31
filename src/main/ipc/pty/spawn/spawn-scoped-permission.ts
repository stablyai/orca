import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '#shared/agent-launch/catalog/tui-agent-config'
import {
  withoutFullAccessArgs,
  withoutFullAccessCommand
} from '#shared/agent-launch/permissions/agent-full-access-args'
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

function stripRecipesFromRange(
  agent: TuiAgent,
  text: string,
  shell: AgentStartupShell,
  startIndex: number
): string {
  const parsed = tokenizeStartupCommand(text, shell)
  if (!parsed.ok) {
    return text
  }
  const recipes = recipeTokensForAgent(agent)
  if (recipes.length === 0 || startIndex >= parsed.tokens.length) {
    return text
  }
  const afterStart = parsed.tokens.slice(startIndex)
  const { roles } = analyzeAgentChoiceWords(agent, afterStart)
  const ranges: TokenRange[] = []
  for (let index = 0; index < afterStart.length; index += 1) {
    if (roles[index]?.startsWith('value:')) {
      continue
    }
    if (afterStart[index] === '--') {
      break
    }
    const matched = recipes.find(
      (recipe) =>
        index + recipe.length <= afterStart.length &&
        recipe.every((word, offset) => afterStart[index + offset] === word)
    )
    if (matched) {
      ranges.push([startIndex + index, startIndex + index + matched.length])
      index += matched.length - 1
    }
  }
  return cutTokenRanges(text, parsed.spans, ranges)
}

function resolveCommandOverrideProtectedEnd(
  agent: TuiAgent,
  parsedTokens: readonly string[],
  executable: number,
  override: string | undefined,
  shell: AgentStartupShell
): { protectedEnd: number; matchedOverride: boolean } {
  const fallback = { protectedEnd: executable + 1, matchedOverride: false }
  const trimmed = override?.trim()
  if (!trimmed) {
    return fallback
  }
  const overrideParsed = tokenizeStartupCommand(trimmed, shell)
  if (!overrideParsed.ok || overrideParsed.tokens.length === 0) {
    return fallback
  }
  const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  const overrideExec = findAgentExecutableIndex(overrideParsed.tokens, shell, (token) =>
    isAgentExecutableToken(token, names)
  )
  if (overrideExec === -1) {
    return fallback
  }
  const overrideTrailing = overrideParsed.tokens.slice(overrideExec + 1)
  if (executable + 1 + overrideTrailing.length > parsedTokens.length) {
    return fallback
  }
  const matchesTrailing = overrideTrailing.every(
    (token, offset) => parsedTokens[executable + 1 + offset] === token
  )
  if (!matchesTrailing) {
    return fallback
  }
  return {
    protectedEnd: executable + 1 + overrideTrailing.length,
    matchedOverride: overrideTrailing.length > 0 || overrideExec > 0
  }
}

function stripOrcaPermissionRecipes(
  agent: TuiAgent,
  command: string,
  shell: AgentStartupShell,
  preserveCommandOverride?: string
): string {
  if (preserveCommandOverride) {
    const parsed = tokenizeStartupCommand(command, shell)
    if (parsed.ok) {
      const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
      const executable = findAgentExecutableIndex(parsed.tokens, shell, (token) =>
        isAgentExecutableToken(token, names)
      )
      if (executable !== -1) {
        const { protectedEnd, matchedOverride } = resolveCommandOverrideProtectedEnd(
          agent,
          parsed.tokens,
          executable,
          preserveCommandOverride,
          shell
        )
        if (matchedOverride) {
          const splitPos = parsed.spans[protectedEnd - 1]!.end
          const head = command.slice(0, splitPos)
          const tail = command.slice(splitPos)
          const cleanedTail = stripRecipesFromRange(
            agent,
            withoutFullAccessArgs(agent, tail, shell),
            shell,
            0
          ).trim()
          return cleanedTail ? `${head} ${cleanedTail}` : head
        }
      }
    }
  }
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
  return stripRecipesFromRange(agent, withoutFullAccess, shell, executable + 1)
}

function rewriteCommandPermission(
  agent: TuiAgent,
  command: string,
  targetChoice: AgentPermissionChoice,
  shell: AgentStartupShell,
  commandOverride?: string
): string {
  const stripped = stripOrcaPermissionRecipes(
    agent,
    command,
    shell,
    targetChoice === 'own' ? commandOverride : undefined
  )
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
 * before Claude root handling and PTY spawn so symlinked or renderer-planned launches cannot
 * bypass host folder policies. Explicit per-launch permission choices, user-authored permission
 * flags in `agentDefaultArgs` / per-launch `agentArgs` / `extraAgentArgs`, and `agentCmdOverrides`
 * permission flags under `own` retain priority and are preserved.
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
  >,
  launch: {
    launchAgent: TuiAgent | undefined
    command: string | undefined
    env: Record<string, string>
  },
  shell: AgentStartupShell
): Promise<string | undefined> {
  const agent = launch.launchAgent
  const hasSequencedCommand = Boolean(launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV])
  if (
    !agent ||
    input.args.connectionId ||
    input.preAdoptedStablePane ||
    input.args.resumeProviderSession ||
    !input.cwd ||
    (!launch.command && !hasSequencedCommand)
  ) {
    return launch.command
  }
  const settings = input.getSettings?.()
  if (!hasScopedFolderRules(settings)) {
    return launch.command
  }
  if (readLaunchPermissionChoice(input.launchSessionOptions) !== undefined) {
    return launch.command
  }
  const effectiveAuthoredArgs =
    input.authoredAgentArgs !== undefined
      ? input.authoredAgentArgs
      : settings.agentDefaultArgs?.[agent]
  if (
    agentArgsSetPermission(agent, effectiveAuthoredArgs) ||
    agentArgsSetPermission(agent, input.extraAgentArgs)
  ) {
    return launch.command
  }

  const platform: NodeJS.Platform = input.codexRuntime === 'wsl' ? 'linux' : process.platform
  const repoScope = resolveSpawnRepoMetadata(input.store, input.args.worktreeId)
  const resolved = await resolveScopedAgentPermissionOnHost(agent, settings, {
    ...repoScope,
    cwd: input.cwd,
    platform
  })
  const targetChoice = allowedAgentPermission(resolved.choice)
  const commandOverride = settings.agentCmdOverrides?.[agent]
  const nextCommand = launch.command
    ? rewriteCommandPermission(agent, launch.command, targetChoice, shell, commandOverride)
    : launch.command

  applyScopedPermissionEnv(
    agent,
    launch.env,
    targetChoice,
    platform,
    settings.agentDefaultEnv?.[agent]
  )
  const sequenced = launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]
  if (sequenced) {
    launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = rewriteCommandPermission(
      agent,
      sequenced,
      targetChoice,
      shell,
      commandOverride
    )
  }
  return nextCommand
}
