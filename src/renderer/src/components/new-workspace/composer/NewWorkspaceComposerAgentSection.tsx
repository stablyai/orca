import React from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import type { NewWorkspaceComposerCardProps } from './new-workspace-composer-card-props'
import { AgentSettingsButton } from './AgentSettingsButton'
import { ComposerAgentPicker } from './ComposerAgentPicker'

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
  | 'defaultTuiAgent'
  | 'onSetDefaultAgent'
> & {
  advancedLocked?: boolean
  /** Rendered between the agent picker and Advanced, e.g. a prefilled agent prompt. */
  agentDraftSection?: React.ReactNode
  setupFailed?: boolean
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
  advancedLocked = false,
  agentDraftSection,
  setupFailed = false,
  onToggleAdvanced,
  defaultTuiAgent,
  onSetDefaultAgent
}: NewWorkspaceComposerAgentSectionProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="min-w-0 space-y-1" data-contextual-tour-target="workspace-creation-agent">
        <div className="flex items-center justify-between gap-2">
          <label className="text-xs font-medium text-muted-foreground">
            {t('components.newWorkspace.agentOptional', 'Agent [Optional]')}
          </label>
          <AgentSettingsButton onOpen={onOpenAgentSettings} />
        </div>
        <ComposerAgentPicker
          quickAgent={quickAgent}
          agentSurfaceRows={agentSurfaceRows}
          detectedAgentIds={detectedAgentIds}
          disabledTuiAgents={disabledTuiAgents}
          agentPickerDraft={agentPickerDraft}
          agentSetupDisabled={agentSetupDisabled}
          onQuickAgentChange={onQuickAgentChange}
          createDisabled={createDisabled}
          onCreate={onCreate}
          defaultTuiAgent={defaultTuiAgent}
          onSetDefaultAgent={onSetDefaultAgent}
        />
      </div>

      {agentDraftSection}

      <div className="!mb-2 flex items-center gap-2">
        <Button
          type="button"
          variant="disclosure"
          size="sm"
          onClick={onToggleAdvanced}
          disabled={advancedLocked}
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
