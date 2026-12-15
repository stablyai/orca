import { bundledSkillSetupActionLabel } from './bundled-skill-setup-copy'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { useSettingsHostSkillRuntime } from '@/hooks/skills/runtime/use-settings-host-skill-runtime'
import { WslLinearAgentSkillInstallCta } from './WslLinearAgentSkillInstallCta'
import { useCallback, useMemo } from 'react'
import { Download, Loader2, RefreshCw } from 'lucide-react'
import { IntegrationStatusPill } from '@/components/integrations/presentation/integration-status-pill'
import { SkillUnsupportedStatusPill } from '../freshness/SkillFreshnessStatusPill'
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
import { getLinearAgentSkillUpdateTarget } from '@/lib/skills/installation/linear-agent-skill-update-target'
import { cn } from '@/lib/class-names'
import { getLinearAgentSkillSetupInlineRuntimeCopy } from './linear-agent-skill-setup-copy'
import type { LinearAgentSkillPromptSettings } from './linear-agent-skill-runtime'
import { useIntegrationSubordinateRowClass } from '../../integrations/presentation/integration-card-presentation'
import { BundledSkillInstallStatus } from './BundledSkillInstallStatus'
import { BundledSkillReplaceHint } from './BundledSkillReplaceHint'
import { recheckSurfacesAfterAgentSkillInstall } from './agent-skill-recheck-surface-sync'
import { useTranslate } from '@/i18n/use-translate'

type LinearAgentSkillInstallCtaProps = {
  settings: LinearAgentSkillPromptSettings | null | undefined
  hostScope?: SettingsHostScope
}

// Bridge provider setup to its separately installed skill so connected agents can read/edit Linear tasks.
function BundledLinearAgentSkillInstallCta({
  settings,
  hostScope
}: LinearAgentSkillInstallCtaProps): React.JSX.Element | null {
  const t = useTranslate()
  // Match sidebar runtime resolution unless Settings Host menu explicitly picks a host.
  const activeRuntime = useSettingsHostSkillRuntime(hostScope)
  const remote = hostScope
    ? hostScope.target.kind === 'environment'
    : Boolean(settings?.activeRuntimeEnvironmentId?.trim())
  const agentRuntime = activeRuntime.agentRuntime ?? {
    runtime: 'host',
    label: ''
  }
  const skill = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    enabled: activeRuntime.available,
    runtimeTarget: activeRuntime.discoveryRuntimeTarget,
    discoveryTarget: activeRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })
  const skillName = useMemo(
    () => getLinearAgentSkillUpdateTarget(skill.skills, skill.installed).skillName,
    [skill.installed, skill.skills]
  )
  const { refresh } = skill
  const recheckAfterInstall = useCallback(
    () =>
      recheckSurfacesAfterAgentSkillInstall(refresh, undefined, activeRuntime.bundledSkillTarget),
    [activeRuntime.bundledSkillTarget, refresh]
  )
  const skillInstall = useBundledSkillInstall({
    onFinished: recheckAfterInstall,
    target: activeRuntime.bundledSkillTarget
  })
  const { state, ready, install } = skillInstall
  const installing = state.kind === 'installing'
  const action = useBundledSkillInstallAction([skillName], {
    enabled: activeRuntime.available,
    refreshKey: state.kind,
    target: activeRuntime.bundledSkillTarget
  })
  const subordinateRowClass = useIntegrationSubordinateRowClass('space-y-1.5')
  if (!activeRuntime.available) {
    return null
  }
  const replacePaths = action.kind === 'replace' ? action.paths : undefined
  const unsupported = action.kind === 'unsupported' ? action.reason : undefined
  const needsAttention = action.kind === 'attention'
  const planPending = activeRuntime.bundledSkillTarget !== null && action.kind === 'loading'
  const cannotVerify = skill.installedUnverifiable || action.kind === 'unknown'
  const showInstall =
    action.kind !== 'none' &&
    !unsupported &&
    !needsAttention &&
    !cannotVerify &&
    (!skill.installed || action.kind === 'run' || Boolean(replacePaths))

  return (
    <div className={subordinateRowClass}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-medium text-foreground">
          {t('auto.components.settings.linear.agent.skill.install.cta.skillLabel', 'Agent skill:')}{' '}
          <span className="font-mono text-[11px]">{ORCA_LINEAR_SKILL_NAME}</span>
        </p>
        {unsupported ? (
          <SkillUnsupportedStatusPill reason={unsupported} />
        ) : needsAttention ? (
          <IntegrationStatusPill tone="attention">
            {t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')}
          </IntegrationStatusPill>
        ) : skill.loading || planPending ? (
          <IntegrationStatusPill tone="neutral">
            {t('auto.components.settings.linear.agent.skill.install.cta.checking', 'Checking...')}
          </IntegrationStatusPill>
        ) : cannotVerify ? (
          <IntegrationStatusPill tone="attention">
            {t('auto.components.skills.SkillFreshnessStatusPill.checkFailed', 'Check failed')}
          </IntegrationStatusPill>
        ) : skill.installed || action.kind === 'none' ? (
          <IntegrationStatusPill tone="connected">
            {t('auto.components.settings.linear.agent.skill.install.cta.installed', 'Installed')}
          </IntegrationStatusPill>
        ) : (
          <IntegrationStatusPill tone="attention">
            {t(
              'auto.components.settings.linear.agent.skill.install.cta.notInstalled',
              'Not installed'
            )}
          </IntegrationStatusPill>
        )}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="ml-auto gap-1.5"
          onClick={recheckAfterInstall}
          disabled={skill.loading || planPending}
        >
          <RefreshCw className={cn('size-3', skill.loading && 'animate-spin')} />
          {t('auto.components.settings.linear.agent.skill.install.cta.recheck', 'Re-check')}
        </Button>
      </div>
      {skill.error ? <p className="text-xs text-destructive wrap-anywhere">{skill.error}</p> : null}
      {(!skill.loading || unsupported) && (
        <>
          {skill.installed ? null : (
            <p className="text-xs text-muted-foreground">
              {t(
                'auto.components.settings.linear.agent.skill.install.cta.description',
                'Let agents read and edit Linear tasks. Full guided setup (connect + skill + visibility) is under Settings → Task Sources.'
              )}
            </p>
          )}
          {!showInstall ||
          state.kind === 'unsupported' ||
          bundledSkillInstallNeedsAttention(state) ? null : (
            <BundledSkillReplaceHint
              action={action}
              replacing={!installing && Boolean(replacePaths)}
            >
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="w-fit"
                onClick={() => void install([skillName], replacePaths)}
                disabled={installing || !ready || action.kind === 'loading'}
              >
                {installing ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <Download className="size-3" />
                )}
                {installing
                  ? t('auto.components.settings.AgentSkillSetupPanel.installing', 'Installing...')
                  : replacePaths
                    ? t(
                        'auto.components.settings.AgentSkillSetupPanel.replaceWithOrcaCopy',
                        'Replace with Orca’s'
                      )
                    : action.kind === 'run' && action.changes
                      ? bundledSkillSetupActionLabel(action.changes, t)
                      : skill.installed
                        ? t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update')
                        : t(
                            'auto.components.skills.SkillInstallDialog.39acb9e8f4',
                            'Install skill'
                          )}
              </Button>
            </BundledSkillReplaceHint>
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
          {remote || agentRuntime.runtime === 'wsl' ? (
            <p className="text-[11px] text-muted-foreground/70">
              {getLinearAgentSkillSetupInlineRuntimeCopy(remote, agentRuntime, t)}
            </p>
          ) : null}
        </>
      )}
    </div>
  )
}

export function LinearAgentSkillInstallCta(
  props: LinearAgentSkillInstallCtaProps
): React.JSX.Element | null {
  const activeRuntime = useSettingsHostSkillRuntime(props.hostScope)
  if (!activeRuntime.available) {
    return null
  }
  // COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
  if (activeRuntime.agentRuntime?.runtime === 'wsl') {
    return <WslLinearAgentSkillInstallCta {...props} runtime={activeRuntime.agentRuntime} />
  }
  return <BundledLinearAgentSkillInstallCta {...props} />
}
