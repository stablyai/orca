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
  isAgentExecutableToken,
  unwrapAgentCommandSlice
} from '#shared/agent-launch/startup/agent-executable-args'
import {
  detectSequencedSetupAgentGateShell,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV
} from '#shared/agent-launch/startup/setup-agent-sequencing'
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
import {
  isSafeCommandOverride,
  resolveWrapperOverrideHeadEnd
} from './spawn-scoped-permission-override'

type TokenRange = readonly [start: number, end: number]

const REQUIRED_AGENT_SUBCOMMANDS: Partial<Record<TuiAgent, readonly string[]>> = {
  'claude-agent-teams': ['claude-teams'],
  rovo: ['rovodev', 'run'],
  kiro: ['chat']
}

/** Thrown when a restrictive folder permission cannot be safely enforced on a custom command shape. */
class ScopedPermissionEnforcementError extends Error {
  constructor(agent: TuiAgent, choice: AgentPermissionChoice) {
    super(
      `Cannot safely apply folder permission "${choice}" to ${agent} command. Use a direct executable or simple wrapper command override, or choose a permission explicitly for this launch.`
    )
    this.name = 'ScopedPermissionEnforcementError'
  }
}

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
      continue
    }
    const inlineMatched = recipes.some(
      (recipe) => recipe.length === 2 && afterStart[index] === `${recipe[0]}=${recipe[1]}`
    )
    if (inlineMatched) {
      ranges.push([startIndex + index, startIndex + index + 1])
    }
  }
  return cutTokenRanges(text, parsed.spans, ranges)
}

function stripTailRecipes(agent: TuiAgent, tail: string, shell: AgentStartupShell): string {
  return stripRecipesFromRange(agent, withoutFullAccessArgs(agent, tail, shell), shell, 0).trim()
}

function matchCommandOverride(
  command: string,
  innerSlice: { start: number; end: number },
  parsed: { tokens: readonly string[] },
  shell: AgentStartupShell,
  commandOverride: string | undefined
): { headEnd: number; wrapperTokens: readonly string[] } | null {
  const trimmed = commandOverride?.trim()
  if (!trimmed) {
    return null
  }
  const overrideSlice = unwrapAgentCommandSlice(trimmed, shell)
  const overridePrefix = trimmed.slice(0, overrideSlice.start)
  if (overridePrefix && !command.slice(0, innerSlice.start).endsWith(overridePrefix)) {
    return null
  }
  const overrideInner = trimmed.slice(overrideSlice.start, overrideSlice.end)
  const overrideParsed = tokenizeStartupCommand(overrideInner, shell)
  if (!overrideParsed.ok || !isSafeCommandOverride(overrideInner, overrideParsed, shell)) {
    return null
  }
  const overrideStart = shell === 'powershell' && overrideParsed.tokens[0] === '&' ? 1 : 0
  const overrideTokens = overrideParsed.tokens.slice(overrideStart)
  const cmdStart = shell === 'powershell' && parsed.tokens[0] === '&' ? 1 : 0
  if (
    overrideTokens.length === 0 ||
    cmdStart + overrideTokens.length > parsed.tokens.length ||
    !overrideTokens.every((token, offset) => parsed.tokens[cmdStart + offset] === token)
  ) {
    return null
  }
  return {
    headEnd: cmdStart + overrideTokens.length - 1,
    wrapperTokens: overrideTokens
  }
}

function resolveDirectExecutableHead(
  agent: TuiAgent,
  tokens: readonly string[],
  shell: AgentStartupShell
): number {
  const names = getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
  const executable = findAgentExecutableIndex(tokens, shell, (token) =>
    isAgentExecutableToken(token, names)
  )
  if (executable === -1) {
    return -1
  }
  const requiredSubcommand = REQUIRED_AGENT_SUBCOMMANDS[agent]
  if (!requiredSubcommand) {
    return executable
  }
  const matchesSubcommand = requiredSubcommand.every(
    (word, offset) => tokens[executable + 1 + offset] === word
  )
  if (matchesSubcommand) {
    return executable + requiredSubcommand.length
  }
  // Agent Teams routes `claude-teams` only as the first argument after `orca`.
  return agent === 'claude-agent-teams' ? -1 : executable
}

function rewriteWrapperOverrideHead(
  agent: TuiAgent,
  head: string,
  wrapperTokens: readonly string[],
  quotedFlags: string,
  shell: AgentStartupShell
): { head: string; flagsInserted: boolean } {
  const wrapperBoundary = resolveWrapperOverrideHeadEnd(wrapperTokens, shell)
  if (wrapperBoundary >= wrapperTokens.length - 1) {
    return { head, flagsInserted: false }
  }
  const parsed = tokenizeStartupCommand(head, shell)
  if (!parsed.ok) {
    return { head, flagsInserted: false }
  }
  const cmdStart = shell === 'powershell' && parsed.tokens[0] === '&' ? 1 : 0
  const boundaryTokenIndex = cmdStart + wrapperBoundary
  if (boundaryTokenIndex >= parsed.spans.length - 1) {
    return { head, flagsInserted: false }
  }
  const splitPos = parsed.spans[boundaryTokenIndex]!.end
  const wrapperHead = head.slice(0, splitPos)
  const cleanedOverrideTail = stripTailRecipes(agent, head.slice(splitPos), shell)
  if (!cleanedOverrideTail) {
    return { head: wrapperHead, flagsInserted: false }
  }
  const tailParsed = tokenizeStartupCommand(cleanedOverrideTail, shell)
  const tailHasTerminator =
    tailParsed.ok &&
    analyzeAgentChoiceWords(agent, tailParsed.tokens).roles.some((role) => role === 'terminator')
  if (tailHasTerminator) {
    const parts = [wrapperHead, ...(quotedFlags ? [quotedFlags] : []), cleanedOverrideTail]
    return { head: parts.join(' '), flagsInserted: true }
  }
  return { head: `${wrapperHead} ${cleanedOverrideTail}`, flagsInserted: false }
}

function cleanPrefixAssignments(
  agent: TuiAgent,
  prefix: string,
  targetChoice: AgentPermissionChoice,
  shell: AgentStartupShell
): string {
  if (!prefix || targetChoice === 'full-access') {
    return prefix
  }
  const cleaned = withoutFullAccessCommand(agent, prefix.trimEnd(), shell)
  return cleaned ? `${cleaned} ` : ''
}

function formatRewrittenCommand(
  prefix: string,
  head: string,
  quotedFlags: string,
  cleanedTail: string,
  suffix: string
): string {
  const parts = [head, ...(quotedFlags ? [quotedFlags] : []), ...(cleanedTail ? [cleanedTail] : [])]
  return `${prefix}${parts.join(' ')}${suffix}`
}

function rewriteCommandPermission(
  agent: TuiAgent,
  command: string,
  targetChoice: AgentPermissionChoice,
  shell: AgentStartupShell,
  commandOverride?: string
): string {
  const slice = unwrapAgentCommandSlice(command, shell)
  const prefix = cleanPrefixAssignments(agent, command.slice(0, slice.start), targetChoice, shell)
  const inner = command.slice(slice.start, slice.end)
  const suffix = command.slice(slice.end)
  const targetRaw = agentPermissionArgs(agent, targetChoice)
  const parsedTarget = targetRaw ? tokenizeStartupCommand(targetRaw, 'posix') : null
  const quotedFlags =
    parsedTarget?.ok && parsedTarget.tokens.length > 0
      ? parsedTarget.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
      : ''
  const isRestrictive = targetChoice !== 'full-access' && targetChoice !== 'own'
  const requiresCliBoundary = quotedFlags.length > 0 || recipeTokensForAgent(agent).length > 0

  const parsed = tokenizeStartupCommand(inner, shell)
  if (!parsed.ok) {
    if (isRestrictive && requiresCliBoundary) {
      throw new ScopedPermissionEnforcementError(agent, targetChoice)
    }
    return command
  }

  const overrideMatch = matchCommandOverride(command, slice, parsed, shell, commandOverride)
  const directHead = resolveDirectExecutableHead(agent, parsed.tokens, shell)

  if (targetChoice === 'own' && overrideMatch) {
    const splitPos = parsed.spans[overrideMatch.headEnd]!.end
    const head = inner.slice(0, splitPos)
    const cleanedTail = stripTailRecipes(agent, inner.slice(splitPos), shell)
    return formatRewrittenCommand(prefix, head, '', cleanedTail, suffix)
  }

  if (directHead !== -1) {
    const splitPos = parsed.spans[directHead]!.end
    const head = inner.slice(0, splitPos)
    const cleanedTail = stripTailRecipes(agent, inner.slice(splitPos), shell)
    return formatRewrittenCommand(prefix, head, quotedFlags, cleanedTail, suffix)
  }

  if (overrideMatch) {
    const splitPos = parsed.spans[overrideMatch.headEnd]!.end
    const rewrittenHead = rewriteWrapperOverrideHead(
      agent,
      inner.slice(0, splitPos),
      overrideMatch.wrapperTokens,
      quotedFlags,
      shell
    )
    const cleanedTail = stripTailRecipes(agent, inner.slice(splitPos), shell)
    return formatRewrittenCommand(
      prefix,
      rewrittenHead.head,
      rewrittenHead.flagsInserted ? '' : quotedFlags,
      cleanedTail,
      suffix
    )
  }

  if (isRestrictive && requiresCliBoundary) {
    throw new ScopedPermissionEnforcementError(agent, targetChoice)
  }
  return command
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
  if (sequenced) {
    // Windows setup gates always execute ORCA_SEQUENCED_STARTUP_COMMAND via PowerShell 5.1.
    const sequencedShell: AgentStartupShell = setupGateShell ?? shell
    launch.env[SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV] = rewriteCommandPermission(
      agent,
      sequenced,
      targetChoice,
      sequencedShell,
      commandOverride
    )
  }
  return nextCommand
}
