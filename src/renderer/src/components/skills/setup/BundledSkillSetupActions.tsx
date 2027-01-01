import type { ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { recheckSurfacesAfterAgentSkillInstall } from '@/components/skills/setup/agent-skill-recheck-surface-sync'
import type { AgentSkillSetupPanelProps } from '@/components/skills/setup/agent-skill-setup-panel-props'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** A setup panel's buttons: the install button, Re-check, and why installing is not possible. */
export function BundledSkillSetupActions({
  installButton,
  isRow,
  checklist,
  ready,
  showRecheck,
  loading,
  onRecheck,
  freshnessSkillName
}: {
  installButton: ReactNode
  isRow: boolean
  checklist: boolean
  ready: boolean
  showRecheck: boolean
  loading: boolean
} & Pick<AgentSkillSetupPanelProps, 'onRecheck' | 'freshnessSkillName'>): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className={cn('flex flex-wrap items-center gap-2', isRow ? 'shrink-0' : 'mt-3')}>
      {installButton}
      {showRecheck ? (
        <Button
          type="button"
          variant={checklist ? 'outline' : 'ghost'}
          size="sm"
          className="gap-1.5"
          onClick={() => recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName)}
          disabled={loading}
        >
          <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} />
          {t('auto.components.settings.AgentSkillSetupPanel.c689392435', 'Re-check')}
        </Button>
      ) : null}
      {ready ? null : (
        <p className="basis-full text-[12px] leading-snug text-muted-foreground">
          {t(
            'auto.components.settings.AgentSkillSetupPanel.hostUnavailable',
            "Orca can't install skills on this workspace's machine yet."
          )}
        </p>
      )}
    </div>
  )
}
