import type {
  BundledSkillObserved,
  BundledSkillPlan
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import type {
  DiscoveredSkill,
  SkillDiscoverySource
} from '../../../../../shared/skills/discovery/skills'

import { Monitor, Server } from 'lucide-react'
import { useSkillDiscoveryHostLabel } from '@/components/skills/catalog/use-skill-discovery-host-label'
import { Badge } from '@/components/ui/badge'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import type { ProjectAgentSkillRuntime } from '@/lib/skills/runtime/project-skill-runtime'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { useDetectedAgents } from '@/lib/agent-session/launch/inventory/useDetectedAgents'
import {
  type OrchestrationSkillAgentStatus,
  codexHomeOrchestrationSkill,
  getOrchestrationSkillAgentStatuses,
  keptSkillReadableNow,
  sortOrchestrationAgents
} from '@/lib/skills/orchestration-skill-coverage'
import { ORCHESTRATION_SKILL_NAME } from '@/lib/skills/installation/agent-feature-skill-names'
import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

type AgentCoverageStatus = OrchestrationSkillAgentStatus & { needsAttention?: boolean }

function skillReadFailed(observed: BundledSkillObserved | undefined): boolean {
  return (
    observed?.kind === 'unreadable' ||
    (observed?.kind === 'folder' &&
      observed.entries.includes('SKILL.md:file') &&
      observed.skillDigest === null)
  )
}

function getAgentCoverageSummary(
  props: {
    loading: boolean
    totalCount: number
    installedCount: number
    fullCoverage: boolean
    noCoverage: boolean
  },
  t: Translate = translate
): string {
  const { loading, totalCount, installedCount, fullCoverage, noCoverage } = props

  if (loading) {
    return t(
      'auto.components.settings.OrchestrationSkillAgentCoverage.checking',
      'Checking installed agents and skill paths…'
    )
  }
  if (totalCount === 0) {
    return t(
      'auto.components.settings.OrchestrationSkillAgentCoverage.noAgents',
      'No agent CLIs detected on PATH. Install agents in Settings → Agents, then re-check.'
    )
  }
  if (fullCoverage) {
    return t(
      'auto.components.settings.OrchestrationSkillAgentCoverage.fullCoverage',
      'All {{value0}} detected agents have the skill.',
      {
        value0: totalCount,
        count: totalCount,
        defaultValue_one: 'All 1 detected agent has the skill.'
      }
    )
  }
  if (noCoverage) {
    return t(
      'auto.components.settings.OrchestrationSkillAgentCoverage.noCoverage',
      'Install the skill above, then re-check.'
    )
  }
  return t(
    'auto.components.settings.OrchestrationSkillAgentCoverage.partialCoverage',
    '{{value0}} of {{value1}} detected agents have the skill.',
    { value0: installedCount, value1: totalCount }
  )
}

function AgentCoverageChip({ status }: { status: AgentCoverageStatus }): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs',
        status.installed
          ? 'border-status-success-border bg-status-success-background text-foreground'
          : 'border-border/60 bg-muted/20 text-muted-foreground'
      )}
    >
      <AgentIcon agent={status.agent} size={12} />
      <span className="font-medium text-foreground">{status.label}</span>
      <span
        className={cn(
          'text-[10px] font-medium',
          status.installed ? 'text-status-success' : 'text-muted-foreground'
        )}
      >
        {status.needsAttention
          ? t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')
          : status.installed
            ? t('auto.components.settings.OrchestrationSkillAgentCoverage.1e8f8d8fae', 'Ready')
            : t('auto.components.settings.OrchestrationSkillAgentCoverage.ffe13e36fb', 'Missing')}
      </span>
    </span>
  )
}

export function OrchestrationSkillAgentCoverage(props: {
  runtimeTarget: RuntimeClientTarget | null
  agentRuntime?: ProjectAgentSkillRuntime
  plan?: BundledSkillPlan
  skills: readonly DiscoveredSkill[]
  sources: readonly SkillDiscoverySource[]
  loading: boolean
  scanFailed?: boolean
  embedded?: boolean
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { skills, sources, loading: skillsLoading, embedded = false, className } = props
  const { runtimeTarget, agentRuntime } = props
  const hostLabel = useSkillDiscoveryHostLabel(runtimeTarget)
  const hostName = agentRuntime?.runtime === 'wsl' ? agentRuntime.label : hostLabel
  const HostIcon = runtimeTarget?.kind === 'environment' ? Server : Monitor
  const { detectedIds, isLoading: agentsLoading } = useDetectedAgents(
    props.plan ? undefined : { kind: 'local' }
  )
  const ops = props.plan?.skills.find((skill) => skill.name === ORCHESTRATION_SKILL_NAME)?.ops ?? []
  const plannedAgents = sortOrchestrationAgents([...new Set(ops.flatMap((op) => op.agents))])
  const sharedOp = ops.find((op) => op.role === 'shared')
  const shared = sharedOp?.observed
  const readableShared = shared?.kind === 'folder' && shared.skillDigest !== null
  const agentStatuses: AgentCoverageStatus[] = props.plan
    ? plannedAgents.map((agent) => {
        const agentOps = ops.filter((op) => op.agents.some((provider) => provider === agent))
        const installedInPlan = agentOps.some(
          (op) =>
            keptSkillReadableNow(op, sharedOp) ||
            (op.observed.kind === 'folder' && op.observed.skillDigest !== null) ||
            (op.observed.kind === 'link' && op.reason === 'shared-not-current' && readableShared)
        )
        const codexHome =
          agent === 'codex' && !installedInPlan && props.plan?.scope === 'global'
            ? codexHomeOrchestrationSkill(skills, sources)
            : undefined
        const installed = installedInPlan || codexHome === 'ready'
        return {
          agent,
          label: getAgentLabel(agent),
          installed,
          needsAttention:
            !installed &&
            (codexHome === 'unknown' ||
              (codexHome === 'missing' && props.scanFailed) ||
              agentOps.some(
                (op) =>
                  skillReadFailed(op.observed) ||
                  (op.observed.kind === 'link' &&
                    op.reason === 'shared-not-current' &&
                    skillReadFailed(shared))
              ))
        }
      })
    : getOrchestrationSkillAgentStatuses(skills, detectedIds ?? [], sources)
  const loading = props.plan
    ? props.plan.scope === 'global' &&
      skillsLoading &&
      agentStatuses.some((status) => status.agent === 'codex' && !status.installed)
    : skillsLoading || agentsLoading || detectedIds === null
  const installedCount = agentStatuses.filter((status) => status.installed).length
  const totalCount = agentStatuses.length
  const fullCoverage = !loading && totalCount > 0 && installedCount === totalCount
  const noCoverage =
    !loading &&
    totalCount > 0 &&
    installedCount === 0 &&
    !agentStatuses.some((status) => status.agent === 'codex' && status.needsAttention)
  const showAgentChips = !loading && totalCount > 0 && !fullCoverage
  const summary = getAgentCoverageSummary(
    {
      loading,
      totalCount,
      installedCount,
      fullCoverage,
      noCoverage
    },
    t
  )

  return (
    <div
      className={cn(
        embedded ? 'space-y-2.5' : 'space-y-4 border-t border-border/60 pt-6',
        className
      )}
    >
      <div className="space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-sm font-medium text-foreground">
            {t(
              'auto.components.settings.OrchestrationSkillAgentCoverage.6dec5ce2d2',
              'Agent coverage'
            )}
          </h3>
          {runtimeTarget && hostName?.trim() ? (
            <Badge variant="hostContext" className="min-w-0 max-w-48 shrink">
              <HostIcon aria-hidden="true" className="shrink-0" />
              <span dir="auto" className="truncate" title={hostName}>
                {hostName}
              </span>
            </Badge>
          ) : null}
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{summary}</p>
      </div>

      {showAgentChips ? (
        <div className="flex flex-wrap gap-1.5">
          {agentStatuses.map((status) => (
            <AgentCoverageChip key={status.agent} status={status} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
