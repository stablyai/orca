import React from 'react'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { listedAgentIds } from '../../../../../shared/agent-launch/picker/agent-launch-picker-listing'
import { agentPickerEntriesFromRows } from '../../../../../shared/agent-launch/picker/agent-launch-picker'
import { ChevronDown, Settings2 } from 'lucide-react'
import type AgentCombobox from '@/components/agent/AgentCombobox'
import { AgentLaunchPicker } from '@/components/agent/AgentLaunchPicker'
import { HarnessFlowComposerSection } from '@/components/harness/HarnessFlowComposerSection'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'

type NewWorkspaceComposerAgentSectionProps = Pick<
  NewWorkspaceComposerCardProps,
  | 'quickAgent'
  | 'agentSurfaceRows'
  | 'agentPickerDraft'
  | 'agentSetupDisabled'
  | 'onQuickAgentChange'
  | 'detectedAgentIds'
  | 'disabledTuiAgents'
  | 'onOpenAgentSettings'
  | 'createDisabled'
  | 'onCreate'
  | 'advancedOpen'
  | 'onToggleAdvanced'
  | 'repoId'
  | 'selectedProjectId'
> & {
  setupFailed?: boolean
  defaultTuiAgent: React.ComponentProps<typeof AgentCombobox>['defaultAgent']
  handleSetDefaultAgent: (
    next: Parameters<NonNullable<React.ComponentProps<typeof AgentCombobox>['onSetDefault']>>[0]
  ) => void
}

export function NewWorkspaceComposerAgentSection({
  quickAgent,
  agentSurfaceRows,
  detectedAgentIds,
  disabledTuiAgents,
  agentPickerDraft,
  agentSetupDisabled,
  onQuickAgentChange,
  onOpenAgentSettings,
  createDisabled,
  onCreate,
  advancedOpen,
  setupFailed = false,
  onToggleAdvanced,
  defaultTuiAgent,
  handleSetDefaultAgent,
  repoId,
  selectedProjectId
}: NewWorkspaceComposerAgentSectionProps): React.JSX.Element {
  const t = useTranslate()
  const pendingAgents = React.useMemo(
    () =>
      listedAgentIds({
        detected: detectedAgentIds,
        disabled: disabledTuiAgents,
        kept: quickAgent
      }),
    [detectedAgentIds, disabledTuiAgents, quickAgent]
  )
  const pending = agentSurfaceRows?.model.state === 'loading' && pendingAgents.length > 0
  const getPendingEntries = React.useCallback(
    () =>
      agentPickerEntriesFromRows(
        pendingAgents.map((agent) => ({ kind: 'terminal', agent })),
        pendingAgents,
        () => ({ terminal: {}, structured: {} }),
        getAgentLabel,
        defaultTuiAgent
      ),
    [pendingAgents, defaultTuiAgent]
  )
  return (
    <>
      <div className="min-w-0 space-y-1" data-contextual-tour-target="workspace-creation-agent">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">
            {t('components.newWorkspace.agentOptional', 'Agent [Optional]')}
          </label>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={(event) => onOpenAgentSettings(event.currentTarget)}
                tabIndex={-1}
                className="size-5 shrink-0 rounded-sm text-muted-foreground hover:text-foreground"
                aria-label={t(
                  'auto.components.NewWorkspaceComposerCard.ab63f25397',
                  'Open agent settings'
                )}
              >
                <Settings2 className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6}>
              {t('auto.components.NewWorkspaceComposerCard.ba64270bdb', 'Configure agents')}
            </TooltipContent>
          </Tooltip>
        </div>
        <AgentLaunchPicker
          model={agentSurfaceRows?.model ?? { state: 'loading', placeholderCount: 2 }}
          agent={quickAgent}
          value={agentPickerDraft}
          cli={agentSurfaceRows?.selection.cli === true}
          getPendingEntries={pending ? getPendingEntries : undefined}
          setupDisabled={agentSetupDisabled}
          onTriggerEnter={createDisabled ? undefined : onCreate}
          emptyLabel={t('auto.components.agent.AgentCombobox.986f946354', 'Blank Terminal')}
          defaultAgent={defaultTuiAgent}
          onSetDefault={handleSetDefaultAgent}
          onSelectBlankTerminal={() => onQuickAgentChange(null)}
          onPick={(agent, draft, entry) => onQuickAgentChange(agent, draft?.surface, draft, entry)}
        />
      </div>
      {/* A flow needs an agent to drive it, so Blank Terminal hides the picker. */}
      <HarnessFlowComposerSection
        repoId={repoId || null}
        memoryKey={repoId || selectedProjectId || 'global'}
        disabled={quickAgent === null}
      />

      <div className="!mb-2 flex items-center gap-2">
        <Button
          type="button"
          variant="disclosure"
          size="sm"
          onClick={onToggleAdvanced}
          aria-expanded={advancedOpen}
          className="-ml-2"
        >
          {t('auto.components.NewWorkspaceComposerCard.f0470c7383', 'Advanced')}
          <ChevronDown
            className={cn(
              'size-4 transition-transform motion-reduce:transition-none',
              advancedOpen && 'rotate-180'
            )}
          />
        </Button>
        {import.meta.env.DEV && !advancedOpen && setupFailed ? (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-destructive">
            <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
            {t('auto.components.NewWorkspaceComposerCard.setupFailedShort', 'Failed')}
          </span>
        ) : null}
      </div>
    </>
  )
}
