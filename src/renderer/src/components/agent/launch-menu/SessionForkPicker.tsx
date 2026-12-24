import { useMemo, useState, type Ref } from 'react'
import { useAiVaultSessionRefresh } from '@/components/right-sidebar/ai-vault/scanning/ai-vault-session-refresh'
import { resolveAiVaultPanelSessionListRequest } from '@/components/right-sidebar/ai-vault/scanning/ai-vault-panel-session-list-request'
import { selectAiVaultPanelWorkspace } from '@/components/right-sidebar/ai-vault/scope/ai-vault-panel-workspace'
import { SessionTime } from '@/components/right-sidebar/ai-vault/session-list/ai-vault-session-time'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { submenuArrowLeftOwnedByTarget } from '@/components/agent/agent-launch-submenu-keys'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { collectAgentPaneConversations } from '@/lib/agent-session/identity/pane-agent-conversations'
import {
  collectSessionForkCandidates,
  sessionForkPickerGroups,
  withForkStartFolder,
  type SessionForkPane,
  type SessionForkPickerGroup,
  type SessionForkPickerRow,
  type SessionForkSource,
  type SessionForkTarget
} from '@/lib/agent-session/resume/cli-fork/session-fork-picker-rows'
import { getAiVaultResumeWorkspaceWslDistro } from '@/lib/agent-session/resume/history/ai-vault-resume-shell'
import {
  getAiVaultResumeWorkspaceExecutionHostId,
  getAiVaultResumeWorkspaceTargetStatus
} from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  aiVaultAgentLabel,
  isAiVaultAgent
} from '../../../../../shared/ai-vault/contracts/ai-vault-types'
import { stripLeadingAgentTitleDecoration } from '../../../../../shared/agent-status/title/agent-title-decoration'
import { aiVaultWorkspaceScopeRoot } from '../../../../../shared/ai-vault/scanning/ai-vault-workspace-scope-root'
import { folderLabel } from '../../../../../shared/ai-vault/session-display/ai-vault-session-filters'
import { resolveTerminalTabTitle } from '../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'

const MAX_ROWS_PER_GROUP = 100

function readForkWorkspace(state: AppState, worktreeId: string) {
  const request = resolveAiVaultPanelSessionListRequest(state, worktreeId)
  const { worktree } = selectAiVaultPanelWorkspace(state, { worktreeId })
  const tabs = state.tabsByWorktree[worktreeId] ?? []
  const target: SessionForkTarget = {
    targetStatus: getAiVaultResumeWorkspaceTargetStatus(state, worktreeId),
    targetExecutionHostId: getAiVaultResumeWorkspaceExecutionHostId(state, worktreeId),
    targetWslDistro: getAiVaultResumeWorkspaceWslDistro(state, worktreeId),
    scopePaths: request.scopePaths
  }
  const panes = collectAgentPaneConversations(state, isAiVaultAgent, {
    worktreeId,
    runningAgentsOnly: true
  }).map(({ agent, executionHostId, providerSession, tabId }): SessionForkPane => {
    const tab = tabs.find((candidate) => candidate.id === tabId)
    return {
      title:
        (tab &&
          stripLeadingAgentTitleDecoration(
            resolveTerminalTabTitle(tab, state.settings?.tabAutoGenerateTitle === true)
          )) ||
        aiVaultAgentLabel(agent),
      session: {
        agent,
        executionHostId,
        sessionId: providerSession.id,
        filePath: providerSession.transcriptPath,
        cwd: null,
        codexHome: undefined
      }
    }
  })
  return { request, target, panes, root: worktree ? aiVaultWorkspaceScopeRoot(worktree) : null }
}

function groupHeading(kind: SessionForkPickerGroup['kind'], t: Translate): string {
  switch (kind) {
    case 'running-here':
      return t('sessionFork.runningHere', 'Running here')
    case 'this-workspace':
      return t('sessionFork.thisWorkspace', 'This workspace')
    case 'elsewhere':
      return t('sessionFork.elsewhere', 'Elsewhere on this host')
    case 'not-in-history':
      return t('sessionFork.notInHistory', 'Not in Session History')
  }
}

export function SessionForkPicker({
  worktreeId,
  detectedAgentIds,
  inputRef,
  onFork
}: {
  worktreeId: string
  detectedAgentIds: readonly string[] | null
  inputRef: Ref<HTMLInputElement>
  onFork: (source: SessionForkSource) => void
}): React.JSX.Element {
  const t = useTranslate()
  // Read once: a subscription would rebuild the pane list on every agent status tick.
  const [{ request, target, panes, root }] = useState(() =>
    readForkWorkspace(useAppStore.getState(), worktreeId)
  )
  const { sessions, loading, error } = useAiVaultSessionRefresh(
    request.scopePaths,
    request.executionHostScope,
    request.sessionLimit
  )
  const [query, setQuery] = useState('')
  const candidates = useMemo(
    () => collectSessionForkCandidates(sessions, panes, target),
    [sessions, panes, target]
  )
  const groups = useMemo(
    () =>
      sessionForkPickerGroups(candidates, {
        query,
        executionHostId: target.targetExecutionHostId,
        typedIdAgents: loading ? null : detectedAgentIds
      }),
    [candidates, detectedAgentIds, loading, query, target]
  )
  return (
    <Command shouldFilter={false} surface="menu" className="h-auto min-h-0">
      <CommandInput
        ref={inputRef}
        variant="picker"
        iconClassName="ml-1"
        wrapperClassName="shrink-0"
        value={query}
        onValueChange={setQuery}
        placeholder={t('sessionFork.search', 'Search sessions or paste an id')}
        trailing={
          loading ? (
            <span className="ml-2 flex shrink-0 text-muted-foreground">
              <LoadingSpinner className="size-3.5" />
            </span>
          ) : null
        }
        onKeyDown={(event) => {
          // Radix closes a submenu on ArrowLeft, which would swallow the caret move.
          if (event.key === 'ArrowLeft' && submenuArrowLeftOwnedByTarget(event.target)) {
            event.stopPropagation()
          }
        }}
      />
      <CommandList className="max-h-80">
        <div className="p-1">
          {error && groups.length > 0 ? (
            <p role="status" className="px-2.5 py-1.5 text-xs text-muted-foreground">
              {error}
            </p>
          ) : null}
          <CommandEmpty>
            {loading
              ? t('sessionFork.loading', 'Loading sessions…')
              : (error ??
                (query.trim()
                  ? t('sessionFork.noMatch', 'No matching sessions')
                  : t('sessionFork.empty', 'No sessions to fork')))}
          </CommandEmpty>
          {groups.map(({ kind, rows }) => (
            <CommandGroup key={kind} variant="menu" heading={groupHeading(kind, t)}>
              {rows.slice(0, MAX_ROWS_PER_GROUP).map((row) => (
                <SessionForkRow
                  key={rowKey(row.source)}
                  row={row}
                  showFolder={kind === 'elsewhere'}
                  onSelect={() => onFork(withForkStartFolder(row.source, root))}
                />
              ))}
              {rows.length > MAX_ROWS_PER_GROUP ? (
                <p className="px-2.5 py-[5px] text-xs text-muted-foreground">
                  {t('sessionFork.more', '{{value0}} more. Search to find them.', {
                    value0: rows.length - MAX_ROWS_PER_GROUP
                  })}
                </p>
              ) : null}
            </CommandGroup>
          ))}
        </div>
      </CommandList>
      <p className="border-t border-border px-3.5 py-2 text-xs text-muted-foreground">
        {t(
          'sessionFork.note',
          'Opens a copy in this workspace. Both sessions edit the same files.'
        )}
      </p>
    </Command>
  )
}

function rowKey(source: SessionForkSource): string {
  return source.kind === 'history-row'
    ? source.session.id
    : `unlisted:${source.session.agent}:${source.session.sessionId}`
}

function SessionForkRow({
  row: { source, title },
  showFolder,
  onSelect
}: {
  row: SessionForkPickerRow
  showFolder: boolean
  onSelect: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { agent, sessionId } = source.session
  const shortId = sessionId.slice(0, 8)
  return (
    <CommandItem
      value={rowKey(source)}
      selection="menu"
      density="menu"
      title={title ?? sessionId}
      onSelect={onSelect}
    >
      <AgentIcon agent={agent} size={14} />
      {title === null ? (
        <span className="min-w-0 flex-1 truncate">
          {t('sessionFork.byId', 'Fork {{value0}}… with {{value1}}', {
            value0: shortId,
            value1: aiVaultAgentLabel(agent)
          })}
        </span>
      ) : (
        <>
          <span className="min-w-0 flex-auto truncate">{title}</span>
          {showFolder ? (
            <span className="max-w-28 min-w-0 truncate text-xs text-muted-foreground">
              {folderLabel(source.session.cwd)}
            </span>
          ) : null}
          <span className="shrink-0 font-mono text-2xs text-muted-foreground">{shortId}</span>
        </>
      )}
      {source.kind === 'history-row' ? (
        <SessionTime
          value={source.session.updatedAt ?? source.session.modifiedAt}
          className="min-w-14 text-right"
        />
      ) : null}
    </CommandItem>
  )
}
