import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { WslLinearAgentSkillInstallCta } from './WslLinearAgentSkillInstallCta'
import { useCallback, useMemo } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useBundledSkillInstallAction } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import {
  bundledSkillInstallNeedsAttention,
  useBundledSkillInstall
} from '@/hooks/skills/installation/use-bundled-skill-install'
import {
  LINEAR_AGENT_SKILL_NAMES,
  ORCA_LINEAR_SKILL_NAME
} from '@/lib/skills/installation/agent-feature-skill-names'
import { getLinearAgentSkillUpdateTarget } from '@/hooks/skills/installation/linear-agent-skill-update-target'
import { cn } from '@/lib/class-names'
import { useIntegrationSubordinateRowClass } from '../../integrations/presentation/integration-card-presentation'
import { BundledSkillInstallButton } from './BundledSkillInstallButton'
import { BundledSkillInstallStatus } from './BundledSkillInstallStatus'
import { LinearSkillStatusPill } from './LinearSkillStatusPill'
import { recheckSurfacesAfterAgentSkillInstall } from './agent-skill-recheck-surface-sync'
import { useTranslate } from '@/i18n/use-translate'

// Bridge provider setup to its separately installed skill so connected agents can read/edit Linear tasks.
function BundledLinearAgentSkillInstallCta(): React.JSX.Element {
  const t = useTranslate()
  // Match sidebar runtime resolution so both surfaces scan/install on the same host or WSL distro.
  const activeRuntime = useActiveProjectSkillRuntime()
  const skill = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    discoveryTarget: activeRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })
  const skillName = useMemo(
    () => getLinearAgentSkillUpdateTarget(skill.skills, skill.installed).skillName,
    [skill.installed, skill.skills]
  )
  const { refresh } = skill
  const recheckAfterInstall = useCallback(
    () => recheckSurfacesAfterAgentSkillInstall(refresh),
    [refresh]
  )
  const skillInstall = useBundledSkillInstall({
    onFinished: recheckAfterInstall,
    target: activeRuntime.bundledSkillTarget
  })
  const { state, ready, install } = skillInstall
  const installing = state.kind === 'installing'
  const action = useBundledSkillInstallAction([skillName], {
    enabled: true,
    refreshKey: state.kind,
    target: activeRuntime.bundledSkillTarget
  })
  const replacePaths = action.kind === 'replace' ? action.paths : undefined
  const unsupported = action.kind === 'unsupported' ? action.reason : undefined
  const needsAttention = action.kind === 'attention'
  const showInstall =
    action.kind !== 'none' &&
    !unsupported &&
    !needsAttention &&
    (!skill.installed || action.kind === 'run' || action.kind === 'unknown' || replacePaths)
  const subordinateRowClass = useIntegrationSubordinateRowClass('space-y-1.5')

  return (
    <div className={subordinateRowClass}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-medium text-foreground">
          {t('auto.components.settings.linear.agent.skill.install.cta.skillLabel', 'Agent skill:')}{' '}
          <span className="font-mono text-[11px]">{ORCA_LINEAR_SKILL_NAME}</span>
        </p>
        <LinearSkillStatusPill
          action={action}
          installed={skill.installed}
          loading={skill.loading}
        />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto gap-1.5"
          onClick={() => void skill.refresh()}
          disabled={skill.loading}
        >
          <RefreshCw className={cn('size-3', skill.loading && 'animate-spin')} />
          {t('auto.components.settings.linear.agent.skill.install.cta.recheck', 'Re-check')}
        </Button>
      </div>
      {skill.error ? <p className="text-xs text-destructive wrap-anywhere">{skill.error}</p> : null}
      {(!skill.loading || unsupported) && (
        <>
          {!showInstall ||
          state.kind === 'unsupported' ||
          bundledSkillInstallNeedsAttention(state) ? null : (
            <BundledSkillInstallButton
              action={action}
              installing={installing}
              installed={skill.installed}
              ready={ready}
              installLabel={t(
                'auto.components.skills.SkillInstallDialog.39acb9e8f4',
                'Install skill'
              )}
              size="xs"
              variant="outline"
              className="w-fit"
              onInstall={() => void install([skillName], replacePaths)}
            />
          )}
          <BundledSkillInstallStatus
            install={skillInstall}
            unsupported={unsupported}
            attention={
              needsAttention
                ? {
                    retry: () => void install([skillName]),
                    message: action.attentionMessage
                  }
                : undefined
            }
            buttonSize="xs"
          />
        </>
      )}
    </div>
  )
}

export function LinearAgentSkillInstallCta(): React.JSX.Element {
  const activeRuntime = useActiveProjectSkillRuntime()
  // COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
  if (activeRuntime.agentRuntime?.runtime === 'wsl') {
    return <WslLinearAgentSkillInstallCta runtime={activeRuntime.agentRuntime} />
  }
  return <BundledLinearAgentSkillInstallCta />
}
