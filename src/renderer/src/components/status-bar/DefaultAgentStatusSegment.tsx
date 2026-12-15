import React, { useCallback, useEffect, useMemo } from 'react'
import { Check, Settings2, Sparkles, Terminal } from 'lucide-react'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { getAgentCatalog, getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { useAppStore } from '../../store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS } from './composition/status-bar-context-menu-policy'
import {
  listSelectableDefaultAgents,
  resolveDefaultAgentSelection,
  resolveDefaultAgentTriggerLabel,
  type DefaultAgentChoice
} from './default-agent-status-selection'

function DefaultAgentStatusSegmentInner({ iconOnly }: { iconOnly: boolean }): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const defaultAgent = useAppStoreKey('settings', (settings) => settings?.defaultTuiAgent)
  const disabledAgents = useAppStoreKey('settings', (settings) => settings?.disabledTuiAgents)
  const detectedAgentIds = useAppStoreKey('detectedAgentIds')

  useEffect(() => {
    void useAppStore.getState().ensureDetectedAgents()
  }, [])

  const detectedIds = useMemo(
    () => (detectedAgentIds === null ? null : new Set(detectedAgentIds)),
    [detectedAgentIds]
  )

  const selection = useMemo(
    () =>
      resolveDefaultAgentSelection({
        defaultAgent,
        disabledAgents
      }),
    [defaultAgent, disabledAgents]
  )

  const selectedAgent = defaultAgent && defaultAgent !== 'blank' ? defaultAgent : null
  const selectableAgents = listSelectableDefaultAgents({
    catalog: getAgentCatalog(),
    detectedIds,
    disabledAgents,
    selectedAgent
  })

  const autoLabel = t('auto.components.status.bar.DefaultAgentStatusSegment.auto', 'Auto')
  const blankLabel = t('auto.components.status.bar.DefaultAgentStatusSegment.blank', 'Blank')
  const agentLabel =
    selection.kind === 'agent' && selection.agentId ? getAgentLabel(selection.agentId) : null
  const triggerLabel = resolveDefaultAgentTriggerLabel({
    selection,
    agentLabel,
    autoLabel,
    blankLabel
  })

  const setDefault = useCallback((next: DefaultAgentChoice) => {
    void useAppStore.getState().updateSettings({ defaultTuiAgent: next })
  }, [])

  const openAgentSettings = useCallback(() => {
    const state = useAppStore.getState()
    state.openSettingsTarget({ pane: 'agents', repoId: null })
    state.openSettingsPage()
  }, [])

  const triggerIcon =
    selection.kind === 'agent' && selection.agentId ? (
      <AgentIcon agent={selection.agentId} size={12} />
    ) : selection.kind === 'blank' ? (
      <Terminal className="size-3 text-muted-foreground" aria-hidden />
    ) : (
      <Sparkles className="size-3 text-muted-foreground" aria-hidden />
    )

  return (
    <DropdownMenu>
      <Tooltip delayDuration={150}>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 hover:bg-accent/70"
              aria-label={t(
                'auto.components.status.bar.DefaultAgentStatusSegment.ariaLabel',
                'Default agent: {{value0}}',
                { value0: triggerLabel }
              )}
            >
              {triggerIcon}
              {!iconOnly ? (
                <span className="max-w-[7rem] truncate text-[11px] font-medium text-muted-foreground">
                  {triggerLabel}
                </span>
              ) : null}
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {t(
            'auto.components.status.bar.DefaultAgentStatusSegment.tooltip',
            'Default agent — {{value0}}',
            { value0: triggerLabel }
          )}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        {...STATUS_BAR_CONTEXT_MENU_EXEMPT_PROPS}
        side="top"
        align="end"
        sideOffset={8}
        className="min-w-[220px]"
      >
        <DropdownMenuLabel>
          {t('auto.components.status.bar.DefaultAgentStatusSegment.title', 'Default Agent')}
        </DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => setDefault(null)}>
          <span className="flex w-4 items-center justify-center">
            {selection.kind === 'auto' ? <Check className="size-3.5" aria-hidden /> : null}
          </span>
          <Sparkles className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="flex-1">{autoLabel}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => setDefault('blank')}>
          <span className="flex w-4 items-center justify-center">
            {selection.kind === 'blank' ? <Check className="size-3.5" aria-hidden /> : null}
          </span>
          <Terminal className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="flex-1">
            {t(
              'auto.components.status.bar.DefaultAgentStatusSegment.blankTerminal',
              'No agent (blank terminal)'
            )}
          </span>
        </DropdownMenuItem>
        {selectableAgents.length > 0 ? <DropdownMenuSeparator /> : null}
        {selectableAgents.map((agent) => {
          const isActive = selection.kind === 'agent' && selection.agentId === agent.id
          return (
            <DropdownMenuItem key={agent.id} onSelect={() => setDefault(agent.id)}>
              <span className="flex w-4 items-center justify-center">
                {isActive ? <Check className="size-3.5" aria-hidden /> : null}
              </span>
              <AgentIcon agent={agent.id} size={14} />
              <span className="flex-1 truncate">{agent.label}</span>
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={openAgentSettings}>
          <Settings2 className="size-3.5" aria-hidden />
          {t('auto.components.status.bar.DefaultAgentStatusSegment.settings', 'Agent settings…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export const DefaultAgentStatusSegment = React.memo(DefaultAgentStatusSegmentInner)
