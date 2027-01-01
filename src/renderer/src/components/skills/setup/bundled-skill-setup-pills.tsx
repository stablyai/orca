import { IntegrationStatusPill } from '@/components/integrations/presentation/integration-status-pill'
import {
  SkillPlanStatusPill,
  SkillUnsupportedStatusPill
} from '@/components/skills/freshness/SkillFreshnessStatusPill'
import type { AgentSkillSetupPanelProps } from '@/components/skills/setup/agent-skill-setup-panel-props'
import type { BundledSkillInstallActionState } from '@/hooks/skills/installation/use-bundled-skill-install-action'
import type { Translate } from '@/i18n/use-translate'
import type { BundledSkillUnsupportedReason } from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import type { BundledSkillPlan } from '#shared/skills/bundled/bundled-skill-plan'

/** What the host's plan says about the skill's copies. */
export function bundledSkillFreshnessPill(
  args: {
    actionKind: BundledSkillInstallActionState['kind']
    unsupported: BundledSkillUnsupportedReason | undefined
    plan: BundledSkillPlan | undefined
    skillNames: readonly string[]
    /** The scan found the skill, or the plan has nothing left to do. */
    effectivelyInstalled: boolean
  } & Pick<AgentSkillSetupPanelProps, 'freshnessSkillName' | 'target'>,
  t: Translate
): React.JSX.Element {
  if (args.unsupported) {
    return <SkillUnsupportedStatusPill reason={args.unsupported} />
  }
  if (args.actionKind === 'loading') {
    return (
      <IntegrationStatusPill tone="neutral">
        {t('auto.components.skills.SkillFreshnessStatusPill.checking', 'Checking...')}
      </IntegrationStatusPill>
    )
  }
  if (args.actionKind === 'unknown') {
    return (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.skills.SkillFreshnessStatusPill.checkFailed', 'Check failed')}
      </IntegrationStatusPill>
    )
  }
  return (
    <SkillPlanStatusPill
      skillName={args.freshnessSkillName ?? args.skillNames[0]}
      plan={args.plan ?? null}
      target={args.target}
      installed={args.effectivelyInstalled}
    />
  )
}

/** The pill beside a setup card's title. */
export function bundledSkillSetupPill(
  args: {
    freshnessPill: React.JSX.Element
    /** No plan to show: the host is being checked, the check failed, or it can't be managed. */
    planMissing: boolean
    failed: boolean
    loading: boolean
    installed: boolean
    effectivelyInstalled: boolean
  },
  t: Translate
): React.JSX.Element {
  if (args.planMissing) {
    return args.freshnessPill
  }
  if (args.failed) {
    return (
      <IntegrationStatusPill tone="attention">
        {t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')}
      </IntegrationStatusPill>
    )
  }
  if (args.loading && !args.installed) {
    return (
      <IntegrationStatusPill tone="neutral">
        {t('auto.components.settings.AgentSkillSetupPanel.68a468752e', 'Checking...')}
      </IntegrationStatusPill>
    )
  }
  return args.effectivelyInstalled ? (
    args.freshnessPill
  ) : (
    <IntegrationStatusPill tone="attention">
      {t('auto.components.settings.AgentSkillSetupPanel.5289300939', 'Not installed')}
    </IntegrationStatusPill>
  )
}
