import { findOptionOccurrence } from '../../cli/command-option-occurrence'
import { agentRequiredValueOptions } from '../../agent-session/options/launch/agent-session-option-agent-args'
import {
  ANTIGRAVITY_EFFORT_FLAGS,
  ANTIGRAVITY_MODEL_FLAGS,
  isAntigravityDashLeveledModel,
  parseAntigravityLevelModelId,
  removeAntigravityEffortArgs
} from '../../agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import type { TuiAgent } from '../catalog/tui-agent'
import {
  resolveAgentLaunchCommand,
  type ResolvedAgentLaunchCommand
} from './tui-agent-launch-command'
import { tokenizeStartupCommand, type AgentStartupShell } from './tui-agent-startup-shell'
import { recordedAgentCommandHead } from './recorded-agent-command-head'

/** Split a recorded command into its program and saved args so session options can replace earlier model/effort flags; a command not built from its args stays whole, as an override that refuses conflicting flags. */
export function peelRecordedAgentCommand(
  command: string,
  agentArgs: string | null | undefined,
  shell: AgentStartupShell
): { head: string; agentArgs: string } {
  const head = recordedAgentCommandHead(command, agentArgs, shell)
  return head === null
    ? { head: command, agentArgs: '' }
    : { head, agentArgs: agentArgs?.trim() ?? '' }
}

/** Apply a live dash-leveled Antigravity model id when it matches the recorded model family, stripping stale --effort so `agy` never rejects a conflicting leveled model + --effort pair. */
export function resolveAntigravityLiveResumeBaseCommand(args: {
  liveModel: string | undefined
  resolvedAgentCommand: string | undefined
  recordedAgentArgs: string | null | undefined
  cmdOverrides: Partial<Record<TuiAgent, string>>
  platform: NodeJS.Platform
  shell: AgentStartupShell
  isRemote?: boolean
  agentHostPlatform?: NodeJS.Platform | null
}): ResolvedAgentLaunchCommand | null {
  const matchedModel = sameFamilyLiveAntigravityModel(
    args.liveModel,
    recordedAntigravityModel(
      args.resolvedAgentCommand,
      args.recordedAgentArgs,
      args.cmdOverrides.antigravity,
      args.shell
    )
  )
  if (!matchedModel) {
    return null
  }
  const peeled = args.resolvedAgentCommand
    ? peelRecordedAgentCommand(args.resolvedAgentCommand, args.recordedAgentArgs, args.shell)
    : null
  const head = peeled ? peeled.head : args.cmdOverrides.antigravity
  const dashLeveled = isAntigravityDashLeveledModel('antigravity', matchedModel)
  if (dashLeveled && commandContainsAntigravityEffortFlag(head, args.shell)) {
    return null
  }
  const rawArgs = peeled ? peeled.agentArgs : (args.recordedAgentArgs ?? '')
  const strippedArgs =
    dashLeveled && rawArgs ? removeAntigravityEffortArgs(rawArgs, args.shell) : rawArgs
  const resolved = resolveAgentLaunchCommand({
    agent: 'antigravity',
    cmdOverrides: peeled ? { ...args.cmdOverrides, antigravity: peeled.head } : args.cmdOverrides,
    platform: args.platform,
    shell: args.shell,
    agentArgs: strippedArgs,
    sessionOptions: { model: matchedModel },
    sessionOptionsOverrideAgentArgs: true,
    isRemote: args.isRemote,
    agentHostPlatform: args.agentHostPlatform
  })
  return resolved.ok ? resolved : null
}

function recordedAntigravityModel(
  command: string | undefined,
  agentArgs: string | null | undefined,
  cmdOverride: string | undefined,
  shell: AgentStartupShell
): string | undefined {
  const source =
    command?.trim() || [cmdOverride?.trim(), agentArgs?.trim()].filter(Boolean).join(' ')
  if (!source) {
    return undefined
  }
  const tokenized = tokenizeStartupCommand(source, shell)
  if (!tokenized.ok) {
    return undefined
  }
  const required = agentRequiredValueOptions('antigravity')
  let cursor = 0
  let model: string | undefined
  for (;;) {
    const found = findOptionOccurrence(
      tokenized.tokens,
      ANTIGRAVITY_MODEL_FLAGS,
      true,
      required,
      cursor
    )
    if (!found) {
      return model
    }
    if (found.value !== undefined) {
      model = found.value
    }
    cursor = found.index + found.consumed
  }
}

/** Match only dash-leveled ids in the recorded model family so orchestrator worker models and unleveled/gateway ids never replace it. */
function sameFamilyLiveAntigravityModel(
  liveModel: string | undefined,
  recordedModel: string | undefined
): string | undefined {
  if (!liveModel || !recordedModel) {
    return undefined
  }
  const liveParsed = parseAntigravityLevelModelId(liveModel)
  if (!liveParsed || liveParsed.separator !== '-') {
    return undefined
  }
  const recordedParsed = parseAntigravityLevelModelId(recordedModel)
  const recordedFamily = recordedParsed?.separator === '-' ? recordedParsed.family : recordedModel
  return liveParsed.family === recordedFamily ? liveModel : undefined
}

function commandContainsAntigravityEffortFlag(
  command: string | undefined,
  shell: AgentStartupShell
): boolean {
  const trimmed = command?.trim()
  if (!trimmed) {
    return false
  }
  const tokenized = tokenizeStartupCommand(trimmed, shell)
  if (!tokenized.ok) {
    return false
  }
  return Boolean(
    findOptionOccurrence(
      tokenized.tokens,
      ANTIGRAVITY_EFFORT_FLAGS,
      true,
      agentRequiredValueOptions('antigravity')
    )
  )
}
