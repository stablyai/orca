import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  DiscoveredSkill,
  SkillDiscoveryResult,
  SkillDiscoverySource,
  SkillDiscoveryTarget,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { agentReadsSkill } from '@/lib/skills/agent-skill-coverage'
import { ORCHESTRATION_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { translate } from '@/i18n/i18n'
import { discoverInstalledAgentSkills } from './installed-agent-skill-discovery'
import { isClaudeDesktopSyncedSkill } from './installed-agent-skill-verdict'

export type InstalledAgentSkillMatchOptions = {
  agent?: TuiAgent
  sources?: readonly SkillDiscoverySource[]
  sourceKinds?: readonly SkillSourceKind[]
}

export function normalizeSkillName(value: string): string {
  return value.trim().toLowerCase()
}

export function isOrchestrationSkillName(skillName: string): boolean {
  return normalizeSkillName(skillName) === ORCHESTRATION_SKILL_NAME
}

function basenameFromPath(pathValue: string): string {
  return pathValue.split(/[\\/]/).findLast(Boolean) ?? pathValue
}

export function hasInstalledAgentSkill(
  skills: readonly DiscoveredSkill[],
  skillName: string,
  options: InstalledAgentSkillMatchOptions = {}
): boolean {
  return hasInstalledAgentSkillNamed(skills, [skillName], options)
}

export function hasInstalledAgentSkillNamed(
  skills: readonly DiscoveredSkill[],
  skillNames: readonly string[],
  options: InstalledAgentSkillMatchOptions = {}
): boolean {
  const expected = new Set(skillNames.map(normalizeSkillName))
  return skills.some((skill) => {
    if (options.agent && !agentReadsSkill(options.agent, skill, options.sources ?? [])) {
      return false
    }
    if (!skill.installed || isClaudeDesktopSyncedSkill(skill)) {
      return false
    }
    if (options.sourceKinds && !options.sourceKinds.includes(skill.sourceKind)) {
      return false
    }
    return (
      expected.has(normalizeSkillName(skill.name)) ||
      (skill.bundledName !== undefined && expected.has(normalizeSkillName(skill.bundledName))) ||
      expected.has(normalizeSkillName(basenameFromPath(skill.directoryPath)))
    )
  })
}

export function selectRemoteHostSkillStateKey(entry: RuntimeEnvironmentStatus | undefined): string {
  if (!entry) {
    return ''
  }
  const unreachable = Boolean(
    entry.snapshot?.retired ||
    entry.snapshot?.transport === 'disconnected' ||
    entry.snapshot?.verification === 'blocked'
  )
  return `${unreachable ? 'disconnected' : 'connected'}:${entry.connectionGeneration ?? 0}:${entry.hostContactEpoch ?? 0}`
}

export function getRuntimeTargetIdentity(
  runtimeTarget: RuntimeClientTarget | null,
  pairingRevision: number | undefined
): string {
  if (!runtimeTarget) {
    return 'unresolved'
  }
  return runtimeTarget.kind === 'environment'
    ? `environment:${runtimeTarget.environmentId}@${pairingRevision ?? ''}`
    : 'local'
}

export async function runSkillDiscoveryScan(args: {
  force: boolean
  discoveryTarget: SkillDiscoveryTarget | undefined
  runtimeTarget: RuntimeClientTarget
  candidateSkillNames: readonly string[]
  sourceKinds: readonly SkillSourceKind[] | undefined
  runtimeRevisionKey?: string
  agent: TuiAgent | undefined
  writeIfCurrent: (write: () => void) => void
  onResult: (next: SkillDiscoveryResult) => void
  onError: (message: string) => void
  onFinally: () => void
}): Promise<boolean> {
  let installedAfterRefresh = false
  try {
    const next = await discoverInstalledAgentSkills(
      args.force,
      args.discoveryTarget,
      args.runtimeTarget,
      args.candidateSkillNames,
      args.sourceKinds,
      args.runtimeRevisionKey
    )
    installedAfterRefresh = hasInstalledAgentSkillNamed(next.skills, args.candidateSkillNames, {
      sourceKinds: args.sourceKinds,
      agent: args.agent,
      sources: next.sources
    })
    args.writeIfCurrent(() => args.onResult(next))
  } catch (refreshError) {
    const message =
      refreshError instanceof Error
        ? refreshError.message
        : translate('auto.hooks.skills.scanInstalledFailed', 'Could not scan installed skills.')
    args.writeIfCurrent(() => args.onError(message))
  } finally {
    // Only the winning generation clears loading, even when a silent refresh supersedes a visible scan.
    args.writeIfCurrent(args.onFinally)
  }
  return installedAfterRefresh
}
