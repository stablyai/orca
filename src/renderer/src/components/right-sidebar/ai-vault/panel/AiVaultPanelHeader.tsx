import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import type { KeyboardEvent, ReactNode, Ref } from 'react'
import { LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  AiVaultAgent,
  AiVaultGroup,
  AiVaultScope,
  AiVaultSession
} from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultSessionWorktreeInfo } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-worktree'
import type { AiVaultOriginalPaneTarget } from '../session-actions/ai-vault-original-pane'
import type { AiVaultResumeInChatEligibility } from '../session-actions/ai-vault-session-resume-in-chat'
import { AiVaultSplitChatsAction } from './AiVaultSplitChatsAction'
import type { ExecutionHostScope } from '../../../../../../shared/execution-host/execution-host'
import { VaultHostScopeMenu, VaultScopeSwitch, VaultViewMenu } from './AiVaultPanelControls'
import type { AiVaultHostScopeOption } from '../scope/ai-vault-host-scope'
import type { AiVaultSessionLimit } from '../session-list/ai-vault-session-limit'

type AiVaultPanelHeaderProps = {
  searching?: boolean
  query: string
  loading: boolean
  hasScanResult: boolean
  activeWorktreePath: string | null
  activeProjectKey: string | null
  scope: AiVaultScope
  executionHostScope: ExecutionHostScope
  hostScopeOptions: readonly AiVaultHostScopeOption[]
  agents: readonly AiVaultAgent[]
  group: AiVaultGroup
  hideEmptySessions: boolean
  sessionLimit: AiVaultSessionLimit
  adjustmentCount: number
  searchInputRef?: Ref<HTMLInputElement>
  headerAction?: ReactNode
  sessions?: readonly AiVaultSession[]
  getSessionResumeInChat?: (session: AiVaultSession) => AiVaultResumeInChatEligibility
  getSessionWorktreeInfo?: (session: AiVaultSession) => AiVaultSessionWorktreeInfo | null
  getOriginalPaneTarget?: (session: AiVaultSession) => AiVaultOriginalPaneTarget | null
  /** Sees search keys first; a handled key is default-prevented. */
  onSearchKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void
  onQueryChange: (query: string) => void
  onScopeChange: (scope: AiVaultScope) => void
  onExecutionHostScopeChange: (scope: ExecutionHostScope) => void
  onAgentEnabledChange: (agent: AiVaultAgent, enabled: boolean) => void
  onAllAgentsEnabledChange: (enabled: boolean) => void
  onGroupChange: (group: AiVaultGroup) => void
  /** Omitted when the list ignores the empty-session setting. */
  onHideEmptySessionsChange?: (hideEmptySessions: boolean) => void
  onSessionLimitChange: (limit: AiVaultSessionLimit) => void
  onReset: () => void
  onRefresh: () => void
}

export function AiVaultPanelHeader({
  query,
  searching = false,
  loading,
  hasScanResult,
  activeWorktreePath,
  activeProjectKey,
  scope,
  executionHostScope,
  hostScopeOptions,
  agents,
  group,
  hideEmptySessions,
  sessionLimit,
  adjustmentCount,
  searchInputRef,
  headerAction,
  sessions,
  getSessionResumeInChat,
  getSessionWorktreeInfo,
  getOriginalPaneTarget,
  onSearchKeyDown,
  onQueryChange,
  onScopeChange,
  onExecutionHostScopeChange,
  onAgentEnabledChange,
  onAllAgentsEnabledChange,
  onGroupChange,
  onHideEmptySessionsChange,
  onSessionLimitChange,
  onReset,
  onRefresh
}: AiVaultPanelHeaderProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="shrink-0 border-b border-sidebar-border px-2.5 py-2">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold text-foreground">
            {/* Why: below 300px the header competes with fixed controls, so compact copy prevents overlap. */}
            <span className="@max-[300px]/ai-vault:hidden">
              {t(
                'auto.components.right.sidebar.AiVaultPanel.sessionHistory',
                'Agent Session History'
              )}
            </span>
            <span className="hidden @max-[300px]/ai-vault:inline">
              {t('auto.components.right.sidebar.AiVaultPanel.agents', 'Agents')}
            </span>
          </div>
          <div className="truncate text-[11px] text-muted-foreground">
            {searching || hasScanResult
              ? t('sessionSearch.panel.indexedHistory', 'Indexed history')
              : t(
                  'auto.components.right.sidebar.AiVaultPanel.resumePastSessions',
                  'Resume past sessions'
                )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 @max-[300px]/ai-vault:gap-0.5">
          <VaultHostScopeMenu
            executionHostScope={executionHostScope}
            hostOptions={hostScopeOptions}
            onExecutionHostScopeChange={onExecutionHostScopeChange}
          />
          <VaultViewMenu
            searching={searching}
            agents={agents}
            group={group}
            hideEmptySessions={hideEmptySessions}
            sessionLimit={sessionLimit}
            adjustmentCount={adjustmentCount}
            onAgentEnabledChange={onAgentEnabledChange}
            onAllAgentsEnabledChange={onAllAgentsEnabledChange}
            onGroupChange={onGroupChange}
            onHideEmptySessionsChange={onHideEmptySessionsChange}
            onSessionLimitChange={onSessionLimitChange}
            onReset={onReset}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={t(
              'auto.components.right.sidebar.AiVaultPanel.refreshSessionHistory',
              'Refresh Session History'
            )}
            aria-label={t(
              'auto.components.right.sidebar.AiVaultPanel.refreshSessionHistory',
              'Refresh Session History'
            )}
            onClick={onRefresh}
            disabled={searching && loading}
            aria-busy={loading}
            className="size-6"
          >
            {loading ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
          </Button>
          {sessions && getSessionResumeInChat && getSessionWorktreeInfo && getOriginalPaneTarget ? (
            <AiVaultSplitChatsAction
              sessions={sessions}
              getSessionResumeInChat={getSessionResumeInChat}
              getSessionWorktreeInfo={getSessionWorktreeInfo}
              getOriginalPaneTarget={getOriginalPaneTarget}
              hidden={searching}
            />
          ) : null}
          {headerAction}
        </div>
      </div>

      <div className="mt-2">
        <VaultScopeSwitch
          scope={scope}
          workspaceAvailable={Boolean(activeWorktreePath)}
          projectAvailable={Boolean(activeProjectKey)}
          onScopeChange={onScopeChange}
        />
      </div>

      <div className="mt-2 flex h-8 items-center gap-1.5 rounded-md border border-sidebar-border bg-input/50 px-2 focus-within:border-sidebar-ring focus-within:ring-[2px] focus-within:ring-sidebar-ring/30">
        <Search className="size-3.5 shrink-0 text-muted-foreground" />
        <ImeInput
          ref={searchInputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t(
            'auto.components.right.sidebar.AiVaultPanel.searchSessions',
            'Search sessions'
          )}
          className="min-w-0 flex-1 bg-transparent py-1.5 text-xs text-foreground outline-none placeholder:text-muted-foreground"
          aria-label={t(
            'auto.components.right.sidebar.AiVaultPanel.searchSessions',
            'Search sessions'
          )}
          onKeyDown={(event) => {
            onSearchKeyDown?.(event)
            // A dialog host clears the search itself before this runs, and prevents its own close.
            if (event.key === 'Escape' && !event.defaultPrevented) {
              event.stopPropagation()
              onQueryChange('')
            }
          }}
          spellCheck={false}
        />
        {searching && loading ? (
          <LoaderCircle className="size-3 animate-spin text-muted-foreground" />
        ) : null}
        {query ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="size-5 rounded-sm text-muted-foreground hover:text-foreground"
            onClick={() => onQueryChange('')}
            aria-label={t('auto.components.right.sidebar.AiVaultPanel.clearSearch', 'Clear search')}
          >
            <X className="size-3" />
          </Button>
        ) : null}
      </div>
    </div>
  )
}
