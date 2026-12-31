import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '#shared/agent-launch/catalog/tui-agent-config'
import {
  withoutFullAccessArgs,
  withoutFullAccessCommand
} from '#shared/agent-launch/permissions/agent-full-access-args'
import { analyzeAgentChoiceWords } from '#shared/agent-launch/permissions/agent-permission-args'
import {
  AGENT_PERMISSION_CHOICES,
  agentPermissionArgs,
  type AgentPermissionChoice
} from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import {
  findAgentExecutableIndex,
  isAgentExecutableToken,
  unwrapAgentCommandSlice
} from '#shared/agent-launch/startup/agent-executable-args'
import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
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

export function stripTailRecipes(agent: TuiAgent, tail: string, shell: AgentStartupShell): string {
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
  const tailRoles = tailParsed.ok ? analyzeAgentChoiceWords(agent, tailParsed.tokens).roles : []
  const terminatorIndex = tailParsed.ok
    ? tailParsed.tokens.findIndex(
        (token, index) => token === '--' && !tailRoles[index]?.startsWith('value:')
      )
    : -1
  if (tailParsed.ok && terminatorIndex !== -1) {
    const terminatorStart = tailParsed.spans[terminatorIndex]!.start
    const beforeTerminator = cleanedOverrideTail.slice(0, terminatorStart).trimEnd()
    const fromTerminator = cleanedOverrideTail.slice(terminatorStart)
    const parts = [
      wrapperHead,
      ...(beforeTerminator ? [beforeTerminator] : []),
      ...(quotedFlags ? [quotedFlags] : []),
      fromTerminator
    ]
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

export function quotedPermissionFlagsForChoice(
  agent: TuiAgent,
  targetChoice: AgentPermissionChoice,
  shell: AgentStartupShell
): string {
  const targetRaw = agentPermissionArgs(agent, targetChoice)
  const parsedTarget = targetRaw ? tokenizeStartupCommand(targetRaw, 'posix') : null
  return parsedTarget?.ok && parsedTarget.tokens.length > 0
    ? parsedTarget.tokens.map((token) => quoteStartupArg(token, shell)).join(' ')
    : ''
}

export function rewriteCommandPermission(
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
  const quotedFlags = quotedPermissionFlagsForChoice(agent, targetChoice, shell)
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
