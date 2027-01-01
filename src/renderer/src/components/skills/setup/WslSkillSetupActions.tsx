// COMPAT(wsl-bridge): removed when WSL runs as an orcad host.
import { Loader2, RefreshCw, Terminal } from 'lucide-react'
import { recheckSurfacesAfterAgentSkillInstall } from '@/components/skills/setup/agent-skill-recheck-surface-sync'
import type { useSkillSetupTerminal } from '@/components/skills/setup/use-skill-setup-terminal'
import type { WslAgentSkillSetupPanelProps } from '@/components/skills/setup/wsl-agent-skill-setup-panel-props'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

type WslSkillSetupActionsProps = {
  setup: ReturnType<typeof useSkillSetupTerminal>
  isRow: boolean
  checklist: boolean
  installed: boolean
  loading: boolean
  installDisabled: boolean
  installLabel: string
  showInstall: boolean
  showRecheck: boolean
} & Pick<WslAgentSkillSetupPanelProps, 'installVariant' | 'onRecheck' | 'freshnessSkillName'>

/** Install or Update, and Re-check, which becomes Retry after a failed setup. */
export function WslSkillSetupActions(props: WslSkillSetupActionsProps): React.JSX.Element {
  const t = useTranslate()
  const { installed, loading, installDisabled, onRecheck, freshnessSkillName } = props
  const { terminalOpen, terminalOpening, setupRunning, openSetupTerminal } = props.setup
  const setupFailed = props.setup.failedExitCode !== null
  return (
    <div className={cn('flex flex-wrap items-center gap-2', props.isRow ? 'shrink-0' : 'mt-3')}>
      {props.showInstall && !setupFailed ? (
        <Button
          type="button"
          variant={props.installVariant}
          size="sm"
          onClick={openSetupTerminal}
          disabled={terminalOpen || installDisabled || terminalOpening}
        >
          {terminalOpening ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : (
            <Terminal className="size-3.5" />
          )}
          {terminalOpening
            ? t('auto.components.settings.AgentSkillSetupPanel.5f818f12ab', 'Preparing...')
            : installed
              ? t('auto.components.settings.AgentSkillSetupPanel.updateLabel', 'Update')
              : props.installLabel}
        </Button>
      ) : null}
      {props.showRecheck || setupFailed ? (
        <Button
          type="button"
          variant={props.checklist ? 'outline' : 'ghost'}
          size="sm"
          className="gap-1.5"
          onClick={() =>
            setupFailed
              ? openSetupTerminal()
              : recheckSurfacesAfterAgentSkillInstall(onRecheck, freshnessSkillName)
          }
          disabled={setupFailed ? installDisabled || terminalOpening || setupRunning : loading}
        >
          <RefreshCw className={cn('size-3.5', (loading || terminalOpening) && 'animate-spin')} />
          {setupFailed
            ? t('auto.components.settings.AgentSkillSetupPanel.retrySetup', 'Retry')
            : t('auto.components.settings.AgentSkillSetupPanel.c689392435', 'Re-check')}
        </Button>
      ) : null}
      {terminalOpening ? (
        <p className="basis-full text-[12px] leading-snug text-muted-foreground">
          {t(
            'auto.components.settings.AgentSkillSetupPanel.4c05b9d7cb',
            'Preparing setup terminal.'
          )}
        </p>
      ) : null}
    </div>
  )
}
