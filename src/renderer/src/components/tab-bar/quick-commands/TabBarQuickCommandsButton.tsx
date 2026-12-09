import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { useAppStore } from '@/store/index'
import { getTerminalQuickCommandHostPromptMaxLength } from '@/lib/terminal/quick-commands/terminal-quick-command-host-prompt-limit'
import { createTerminalQuickCommandDraft } from '@/components/terminal-quick-commands/terminal-quick-command-dialog-draft'

const LazyTerminalQuickCommandDialog = lazyWithRetry(
  () =>
    import('@/components/terminal-quick-commands/TerminalQuickCommandDialog').then((module) => ({
      default: module.TerminalQuickCommandDialog
    })),
  { reloadKey: 'tab-bar-terminal-quick-command-dialog' }
)
import {
  getTerminalQuickCommandScope,
  isTerminalQuickCommandComplete
} from '../../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { runQuickCommandInNewTab } from '@/lib/terminal/quick-commands/run-quick-command-in-new-tab'
import type { TerminalQuickCommand } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { TabBarQuickCommandsMenu } from './TabBarQuickCommandsMenu'
import { useQuickCommandEditorPresence } from './quick-command-editor-presence'
import { useTabBarQuickCommandsShortcut } from './tab-bar-quick-commands-shortcut'
import {
  flattenTerminalQuickCommandHosts,
  type HostedTerminalQuickCommand,
  useTerminalQuickCommandHosts
} from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { terminalQuickCommandMatchesWorkspaceProject } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-project-scope'
import { useCloudSuggestedRunCommands } from '@/hooks/use-cloud-suggested-run-commands'
import { isOrcaCloudRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/orca-cloud-environment-name'

type TabBarQuickCommandsButtonProps = {
  worktreeId: string
  groupId: string
  isFocused: boolean
  overflowMenuOpen?: boolean
  onOverflowMenuOpenChange?: (next: boolean) => void
  /** True when the ⋯ trigger shares a single slot with the play icon (single-pane mode). */
  singleSlotOverflow?: boolean
}

export function TabBarQuickCommandsButton({
  worktreeId,
  groupId,
  isFocused,
  overflowMenuOpen = false,
  onOverflowMenuOpenChange,
  singleSlotOverflow = false
}: TabBarQuickCommandsButtonProps): React.JSX.Element | null {
  const t = useTranslate()
  const recentByGroup = useAppStore((s) => s.recentQuickCommandIdByGroup)
  const repos = useAppStore((s) => s.repos)
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const { executionHostId, hosts, refreshRemoteHost, remoteHostLoadFailed, remoteHostPending } =
    useTerminalQuickCommandHosts(worktreeId)
  const confirm = useConfirmationDialog()
  // A cloud workspace's only host is its sandbox; its package.json scripts are suggested there.
  const cloudEnvironmentId = useAppStore((state) => {
    const parsed = parseExecutionHostId(executionHostId)
    if (parsed?.kind !== 'runtime') {
      return null
    }
    const environment = state.runtimeEnvironments.find((e) => e.id === parsed.environmentId)
    return environment && isOrcaCloudRuntimeEnvironment(environment) ? environment.id : null
  })
  const cloudHost =
    cloudEnvironmentId && hosts.length === 1 && hosts[0].hostId === executionHostId
      ? { hostId: hosts[0].hostId, label: hosts[0].label, environmentId: cloudEnvironmentId }
      : null
  const { commands: suggestedCommands, refresh: refreshSuggestions } = useCloudSuggestedRunCommands(
    worktreeId,
    cloudHost
  )
  const handleMenuOpen = useCallback((): void => {
    refreshRemoteHost()
    refreshSuggestions()
  }, [refreshRemoteHost, refreshSuggestions])
  // Floating terminals have a synthetic workspace ID without a repo; never treat that sentinel as a run target.
  const repoId = useMemo(() => {
    if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
      return null
    }
    const candidate = getRepoIdFromWorktreeId(worktreeId)
    return repos.some((r) => r.id === candidate) ? candidate : null
  }, [worktreeId, repos])

  const { repoCommands, globalCommands } = useMemo(() => {
    const repoList: HostedTerminalQuickCommand[] = []
    const globalList: HostedTerminalQuickCommand[] = []
    for (const entry of flattenTerminalQuickCommandHosts(hosts)) {
      const { command } = entry
      if (!isTerminalQuickCommandComplete(command)) {
        continue
      }
      const scope = getTerminalQuickCommandScope(command)
      if (scope.type === 'global') {
        globalList.push(entry)
      } else if (
        scope.type === 'repo' &&
        terminalQuickCommandMatchesWorkspaceProject(command, {
          commandHostId: entry.hostId,
          projectHostSetups: projectHostSetupProjection.setups,
          targetHostId: executionHostId,
          targetRepoId: repoId
        })
      ) {
        repoList.push(entry)
      }
    }
    // Suggested scripts the user hasn't already saved as a command (same command line).
    const saved = new Set(
      [...repoList, ...globalList].map((entry) =>
        'command' in entry.command ? entry.command.command.trim() : ''
      )
    )
    for (const entry of suggestedCommands) {
      if ('command' in entry.command && !saved.has(entry.command.command)) {
        repoList.push(entry)
      }
    }
    return { repoCommands: repoList, globalCommands: globalList }
  }, [executionHostId, hosts, projectHostSetupProjection.setups, repoId, suggestedCommands])

  const recentId = recentByGroup[groupId] ?? null
  // Prefer group history across scopes, then the first repo command, then a global command.
  const mostRecent = useMemo(() => {
    if (recentId) {
      const match =
        repoCommands.find((entry) => entry.key === recentId) ??
        globalCommands.find((entry) => entry.key === recentId) ??
        repoCommands.find((entry) => entry.command.id === recentId) ??
        globalCommands.find((entry) => entry.command.id === recentId)
      if (match) {
        return match
      }
    }
    return repoCommands[0] ?? globalCommands[0] ?? null
  }, [repoCommands, globalCommands, recentId])

  const [editor, setEditor] = useState<
    | { mode: 'add'; command: TerminalQuickCommand; hostId: ExecutionHostId }
    | { mode: 'edit'; command: TerminalQuickCommand; hostId: ExecutionHostId }
    | null
  >(null)
  const hasOpenedEditor = useLatchedOpen(editor !== null)
  useQuickCommandEditorPresence(worktreeId, editor !== null)

  const totalVisible = repoCommands.length + globalCommands.length
  const hasAnyCommands = totalVisible > 0
  const noopOverflowOpenChange = useMemo(() => () => {}, [])
  const handlesEmptyOverflowShortcut =
    Boolean(repoId) && !hasAnyCommands && Boolean(onOverflowMenuOpenChange)
  // Keep the Open Quick Commands shortcut and app-menu toggle reachable via ⋯ when no commands exist yet.
  useTabBarQuickCommandsShortcut({
    isFocused: isFocused && handlesEmptyOverflowShortcut,
    menuOpen: handlesEmptyOverflowShortcut ? overflowMenuOpen : false,
    onOpenChange: handlesEmptyOverflowShortcut
      ? (onOverflowMenuOpenChange ?? noopOverflowOpenChange)
      : noopOverflowOpenChange
  })
  const prevHasAnyCommandsRef = useRef(hasAnyCommands)
  // Close the single-pane ⋯ menu if commands arrive while it is open and swap the slot to Play.
  useEffect(() => {
    const hadCommands = prevHasAnyCommandsRef.current
    prevHasAnyCommandsRef.current = hasAnyCommands
    if (
      singleSlotOverflow &&
      !hadCommands &&
      hasAnyCommands &&
      overflowMenuOpen &&
      onOverflowMenuOpenChange
    ) {
      onOverflowMenuOpenChange(false)
    }
  }, [singleSlotOverflow, hasAnyCommands, overflowMenuOpen, onOverflowMenuOpenChange])

  const addRepoCommand = (hostId: ExecutionHostId): void => {
    setEditor({
      mode: 'add',
      hostId,
      command: createTerminalQuickCommandDraft({ type: 'repo', repoId: repoId ?? '' })
    })
  }

  const handleSaveCommand = async (next: TerminalQuickCommand): Promise<boolean> =>
    editor ? await useAppStore.getState().upsertTerminalQuickCommand(editor.hostId, next) : false

  const handleDeleteCommand = async (entry: HostedTerminalQuickCommand): Promise<void> => {
    const { command } = entry
    const confirmed = await confirm({
      title: t('common.delete', 'Delete'),
      description: [
        command.label,
        t(
          'auto.components.tab.bar.TabBarQuickCommandsButton.3220e2da27',
          'This quick command will be removed from your saved list.'
        )
      ].join('\n'),
      confirmLabel: t('auto.components.tab.bar.TabBarQuickCommandsButton.be8f0ff166', 'Delete'),
      confirmVariant: 'destructive'
    })
    if (!confirmed) {
      return
    }
    void useAppStore.getState().deleteTerminalQuickCommand(entry.hostId, command.id)
  }

  const handleRun = (entry: HostedTerminalQuickCommand): void => {
    runQuickCommandInNewTab({
      command: entry.command,
      worktreeId,
      groupId,
      historyId: entry.key
    })
  }
  const editorPromptMaxLength = useAppStoreWithHostStatuses((_state, statuses) =>
    editor ? getTerminalQuickCommandHostPromptMaxLength(statuses, editor.hostId) : undefined
  )
  const editorRepos = editor?.hostId.startsWith('runtime:')
    ? repos.filter((repo) => getRepoExecutionHostId(repo) === editor.hostId)
    : repos

  // Hide without a repo run target, including folder workspaces and floating terminals, or when no commands exist.
  if (!repoId || (!hasAnyCommands && !hasOpenedEditor)) {
    return null
  }

  return (
    <>
      {hasAnyCommands ? (
        <TabBarQuickCommandsMenu
          isFocused={isFocused}
          repoCommands={repoCommands}
          globalCommands={globalCommands}
          mostRecent={mostRecent}
          addHosts={hosts}
          hostLoadFailed={remoteHostLoadFailed}
          hostOwnershipPending={remoteHostPending}
          onMenuOpen={handleMenuOpen}
          onAddCommand={addRepoCommand}
          onEditCommand={(entry) =>
            setEditor({ mode: 'edit', command: entry.command, hostId: entry.hostId })
          }
          onDeleteCommand={(entry) => void handleDeleteCommand(entry)}
          onRunCommand={handleRun}
        />
      ) : null}
      {hasOpenedEditor ? (
        <React.Suspense fallback={null}>
          <LazyTerminalQuickCommandDialog
            open={editor !== null}
            mode={editor?.mode ?? 'add'}
            command={editor?.command ?? createTerminalQuickCommandDraft({ type: 'repo', repoId })}
            repos={editorRepos}
            agentPromptMaxLength={editorPromptMaxLength}
            onOpenChange={(open) => !open && setEditor(null)}
            onSave={handleSaveCommand}
          />
        </React.Suspense>
      ) : null}
    </>
  )
}
