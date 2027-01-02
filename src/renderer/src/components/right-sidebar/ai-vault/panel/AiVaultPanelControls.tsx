import type React from 'react'
import { refreshRuntimeEnvironmentCatalog } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  ArchiveRestore,
  ChevronRight,
  FolderOpen,
  SlidersHorizontal,
  PanelsTopLeft,
  Server
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { cn } from '@/lib/class-names'
import {
  AI_VAULT_AGENTS,
  type AiVaultAgent,
  type AiVaultGroup,
  type AiVaultScope
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { ExecutionHostScope } from '../../../../../../shared/execution-host/execution-host'
import {
  agentLabel,
  type AiVaultSessionGroup
} from '../../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import type { AiVaultHistoryFilters } from '@/components/right-sidebar/ai-vault/scope/use-persisted-ai-vault-view-options'
import { useTranslate } from '@/i18n/use-translate'
import { getTranslatedExecutionHostLabel } from '../../../../runtime/hosts/display/execution-host-label'
import { aiVaultHostScopeLabel, type AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import { AiVaultSessionLimitMenu } from '../session-list/AiVaultSessionLimitMenu'
import type { AiVaultSessionLimit } from '@/lib/agent-session/history/ai-vault-session-limit'

const VAULT_HEADER_CONTROL_CLASS = 'size-6 shrink-0'

const AGENT_BULK_ACTION_CLASS =
  'rounded-full px-2 py-0.5 text-[11px] font-normal text-muted-foreground focus:text-foreground'

// Why: match ToggleGroup's spacing+outline qualifiers so selected edges out-specify its border-l-0 collapse.
const VAULT_SCOPE_SELECTED_EDGE_CLASS =
  'data-[spacing=0]:data-[variant=outline]:aria-[checked=true]:border-l data-[spacing=0]:data-[variant=outline]:data-[state=on]:border-l'

const VAULT_SCOPE_TOGGLE_ITEM_CLASS = `h-7 min-h-7 min-w-0 flex-1 basis-0 shrink border border-transparent bg-transparent px-2.5 text-[11px] font-medium leading-none text-foreground shadow-none hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-[checked=true]:border-foreground/20 aria-[checked=true]:bg-foreground/10 aria-[checked=true]:text-foreground aria-[checked=true]:shadow-xs aria-[checked=true]:hover:bg-foreground/15 aria-[checked=true]:hover:text-foreground data-[state=on]:border-foreground/20 data-[state=on]:bg-foreground/10 data-[state=on]:text-foreground data-[state=on]:shadow-xs data-[state=on]:hover:bg-foreground/15 data-[state=on]:hover:text-foreground ${VAULT_SCOPE_SELECTED_EDGE_CLASS} @max-[300px]/ai-vault:px-1.5`

export function VaultGroupHeader({
  group,
  collapsed,
  onToggle
}: {
  group: AiVaultSessionGroup
  collapsed: boolean
  onToggle: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="flex h-8 w-full items-center gap-1.5 px-3 text-left text-xs font-medium text-foreground transition-colors hover:bg-sidebar-accent"
      onClick={onToggle}
      aria-expanded={!collapsed}
    >
      <ChevronRight
        className={cn(
          'size-3 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
          !collapsed && 'rotate-90'
        )}
      />
      <span className="min-w-0 flex-1 truncate">{group.label}</span>
      <span className="font-normal tabular-nums text-muted-foreground">
        {group.sessions.length}
      </span>
    </button>
  )
}

export function VaultScopeSwitch({
  scope,
  workspaceAvailable,
  projectAvailable,
  onScopeChange
}: {
  scope: AiVaultScope
  workspaceAvailable: boolean
  projectAvailable: boolean
  onScopeChange: (scope: AiVaultScope) => void
}): React.JSX.Element {
  const t = useTranslate()
  const workspaceLabel = t(
    'auto.components.right.sidebar.AiVaultPanelControls.workspaceScope',
    'Workspace'
  )
  const projectLabel = t(
    'auto.components.right.sidebar.AiVaultPanelControls.projectScope',
    'Project'
  )
  const allLabel = t('auto.components.right.sidebar.AiVaultPanelControls.allScope', 'All')

  return (
    <ToggleGroup
      type="single"
      value={scope}
      onValueChange={(value) => {
        if (value === 'workspace' || value === 'project' || value === 'all') {
          onScopeChange(value)
        }
      }}
      variant="outline"
      className="h-7 w-full rounded-md border border-sidebar-border bg-sidebar-accent/35 shadow-xs"
      aria-label={t(
        'auto.components.right.sidebar.AiVaultPanelControls.scopeAriaLabel',
        'Session History scope: {{value0}}',
        {
          value0:
            scope === 'workspace'
              ? t(
                  'auto.components.right.sidebar.AiVaultPanelControls.currentWorkspaceLower',
                  'current workspace'
                )
              : scope === 'project'
                ? t(
                    'auto.components.right.sidebar.AiVaultPanelControls.currentProjectLower',
                    'current project'
                  )
                : t(
                    'auto.components.right.sidebar.AiVaultPanelControls.allSessionsLower',
                    'all sessions'
                  )
        }
      )}
    >
      <ToggleGroupItem
        value="workspace"
        disabled={!workspaceAvailable}
        className={VAULT_SCOPE_TOGGLE_ITEM_CLASS}
        title={workspaceLabel}
      >
        <span className="min-w-0 truncate">{workspaceLabel}</span>
      </ToggleGroupItem>
      <ToggleGroupItem
        value="project"
        disabled={!projectAvailable}
        className={VAULT_SCOPE_TOGGLE_ITEM_CLASS}
        title={projectLabel}
      >
        <span className="min-w-0 truncate">{projectLabel}</span>
      </ToggleGroupItem>
      <ToggleGroupItem value="all" className={VAULT_SCOPE_TOGGLE_ITEM_CLASS} title={allLabel}>
        <span className="min-w-0 truncate">{allLabel}</span>
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

export function VaultHostScopeMenu({
  executionHostScope,
  hostOptions,
  onExecutionHostScopeChange
}: {
  executionHostScope: ExecutionHostScope
  hostOptions: readonly AiVaultHostScopeOption[]
  onExecutionHostScopeChange: (scope: ExecutionHostScope) => void
}): React.JSX.Element {
  const t = useTranslate()
  const selectedOption = hostOptions.find((option) => option.id === executionHostScope)
  const label = selectedOption
    ? aiVaultHostScopeLabel(selectedOption, t)
    : getTranslatedExecutionHostLabel(executionHostScope, t)

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        // A fresh profile has no saved-server file to watch until the first CLI add creates it.
        if (open) {
          void refreshRuntimeEnvironmentCatalog()
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 max-w-24 shrink-0 gap-1 px-1.5 text-[11px] font-medium text-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground @max-[340px]/ai-vault:w-6 @max-[340px]/ai-vault:px-0"
          aria-label={t(
            'auto.components.right.sidebar.AiVaultPanelControls.hostScopeAriaLabel',
            'Session History host: {{value0}}',
            { value0: label }
          )}
        >
          <Server className="size-3 shrink-0" />
          <span className="min-w-0 truncate @max-[340px]/ai-vault:hidden">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-44">
        <DropdownMenuLabel>
          {t('auto.components.right.sidebar.AiVaultPanelControls.host', 'Host')}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={executionHostScope}
          onValueChange={(value) => onExecutionHostScopeChange(value as ExecutionHostScope)}
        >
          {hostOptions.map((option) => (
            <DropdownMenuRadioItem key={option.id} value={option.id}>
              {aiVaultHostScopeLabel(option, t)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function VaultViewMenu({
  searching = false,
  agents,
  availableAgents = AI_VAULT_AGENTS,
  group,
  historyFilters,
  hideEmptySessions,
  sessionLimit,
  adjustmentCount,
  onAgentEnabledChange,
  onAllAgentsEnabledChange,
  onGroupChange,
  onHideEmptySessionsChange,
  onSessionLimitChange,
  onReset
}: {
  searching?: boolean
  agents: readonly AiVaultAgent[]
  availableAgents?: readonly AiVaultAgent[]
  group: AiVaultGroup
  historyFilters?: AiVaultHistoryFilters
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
  adjustmentCount: number
  onAgentEnabledChange: (agent: AiVaultAgent, enabled: boolean) => void
  onAllAgentsEnabledChange: (enabled: boolean) => void
  onGroupChange: (group: AiVaultGroup) => void
  onHideEmptySessionsChange?: (hideEmptySessions: boolean) => void
  onSessionLimitChange: (limit: AiVaultSessionLimit) => void
  onReset: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const allAgentsSelected = availableAgents.every((agent) => agents.includes(agent))
  const noAgentsSelected = agents.length === 0

  return (
    <DropdownMenu>
      {/* Like the workspace options button: the count lives in the label, not a badge that reads as unread items. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={VAULT_HEADER_CONTROL_CLASS}
              aria-label={
                adjustmentCount > 0
                  ? t(
                      'auto.components.right.sidebar.AiVaultPanelControls.viewOptionsChangedAriaLabel',
                      'Session History view options ({{count}} changed from default)',
                      { count: adjustmentCount }
                    )
                  : t(
                      'auto.components.right.sidebar.AiVaultPanelControls.viewOptionsAriaLabel',
                      'Session History view options'
                    )
              }
            >
              <SlidersHorizontal className="size-3" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {adjustmentCount > 0
            ? t(
                'auto.components.right.sidebar.AiVaultPanelControls.viewOptionsChanged',
                'View options ({{count}} changed)',
                { count: adjustmentCount }
              )
            : t('auto.components.right.sidebar.AiVaultPanelControls.viewOptions', 'View options')}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" sideOffset={6} className="w-56">
        <div className="flex items-center justify-between px-2 py-1">
          <span className="text-[11px] font-semibold text-muted-foreground">
            {t('auto.components.right.sidebar.AiVaultPanelControls.agents', 'Agents')}
          </span>
          {/* Use menu items so Radix arrow navigation can reach Select all/Clear. */}
          <div className="flex items-center gap-1">
            <DropdownMenuItem
              disabled={allAgentsSelected}
              // Why: preventDefault keeps the menu open for further multi-select.
              onSelect={(event) => {
                event.preventDefault()
                onAllAgentsEnabledChange(true)
              }}
              className={AGENT_BULK_ACTION_CLASS}
            >
              {t(
                'auto.components.right.sidebar.AiVaultPanelControls.selectAllAgents',
                'Select all'
              )}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={noAgentsSelected}
              onSelect={(event) => {
                event.preventDefault()
                onAllAgentsEnabledChange(false)
              }}
              className={AGENT_BULK_ACTION_CLASS}
            >
              {t('auto.components.right.sidebar.AiVaultPanelControls.clearAgents', 'Clear')}
            </DropdownMenuItem>
          </div>
        </div>
        {availableAgents.map((agent) => (
          <DropdownMenuCheckboxItem
            key={agent}
            checked={agents.includes(agent)}
            onCheckedChange={(checked) => onAgentEnabledChange(agent, checked === true)}
            onSelect={(event) => event.preventDefault()}
          >
            <AgentIcon agent={agent} size={14} />
            {agentLabel(agent)}
          </DropdownMenuCheckboxItem>
        ))}
        {!searching && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>
              {t('auto.components.right.sidebar.AiVaultPanelControls.group', 'Group')}
            </DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={group}
              onValueChange={(value) => onGroupChange(value as AiVaultGroup)}
            >
              <DropdownMenuRadioItem value="project">
                <PanelsTopLeft className="size-3.5" />
                {t('auto.components.right.sidebar.AiVaultPanelControls.project', 'Project')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="folder">
                <FolderOpen className="size-3.5" />
                {t('auto.components.right.sidebar.AiVaultPanelControls.folder', 'Folder')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="agent">
                <ArchiveRestore className="size-3.5" />
                {t('auto.components.right.sidebar.AiVaultPanelControls.agent', 'Agent')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            {onHideEmptySessionsChange ? (
              <DropdownMenuCheckboxItem
                checked={hideEmptySessions}
                onCheckedChange={(checked) => onHideEmptySessionsChange(checked === true)}
                onSelect={(event) => event.preventDefault()}
              >
                {t(
                  'auto.components.right.sidebar.AiVaultPanelControls.hideEmptySessions',
                  'Hide empty sessions'
                )}
              </DropdownMenuCheckboxItem>
            ) : null}
            <AiVaultSessionLimitMenu
              sessionLimit={sessionLimit}
              onSessionLimitChange={onSessionLimitChange}
            />
          </>
        )}
        {historyFilters && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={historyFilters.resumableOnly}
              onCheckedChange={(checked) => historyFilters.set('resumableOnly', checked === true)}
              onSelect={(event) => event.preventDefault()}
            >
              {t('sessionSearch.panel.resumableOnly', 'Resumable in chat only')}
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={historyFilters.hideGeneratedTitles}
              onCheckedChange={(checked) =>
                historyFilters.set('hideGeneratedTitles', checked === true)
              }
              onSelect={(event) => event.preventDefault()}
            >
              {t('sessionSearch.panel.hideGeneratedTitles', 'Hide placeholder titles')}
            </DropdownMenuCheckboxItem>
          </>
        )}
        {adjustmentCount > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onReset}>
              {t('auto.components.right.sidebar.AiVaultPanelControls.resetView', 'Reset view')}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
