import { toast } from 'sonner'
import {
  captureQuickCommandTerminal,
  sendToQuickCommandTerminal,
  type QuickCommandTerminal
} from './quick-command-terminal-target'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import React, { useMemo, useState } from 'react'
import { lazyWithLocalRetry } from '@/app-shell/startup/lazy-with-retry'
import { LazyOverlayBoundary } from '@/components/error-boundaries/LazyOverlayBoundary'
import { useLatchedOpen } from '@/hooks/use-latched-open'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { getTerminalQuickCommandHostPromptMaxLength } from '@/lib/terminal/quick-commands/terminal-quick-command-host-prompt-limit'
import { createTerminalQuickCommandDraft } from '@/components/terminal-quick-commands/terminal-quick-command-dialog-draft'

const LazyTerminalQuickCommandDialog = lazyWithLocalRetry(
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
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { useTranslate } from '@/i18n/use-translate'
import { focusFrontPane } from '@/components/tab-group/front-pane-focus'
import { TabBarQuickCommandsMenu } from './TabBarQuickCommandsMenu'
import { useQuickCommandEditorPresence } from './quick-command-editor-presence'
import { useTabBarQuickCommandsShortcut } from './tab-bar-quick-commands-shortcut'
import {
  flattenTerminalQuickCommandHosts,
  type HostedTerminalQuickCommand,
  useTerminalQuickCommandHosts
} from '@/lib/terminal/quick-commands/use-terminal-quick-command-hosts'
import { getQuickCommandScopeRepos } from '@/lib/terminal/quick-commands/quick-command-scope-repos'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { terminalQuickCommandMatchesWorkspaceProject } from '../../../../../shared/terminal/quick-commands/terminal-quick-command-project-scope'

type TabBarQuickCommandsButtonProps = {
  worktreeId: string
  groupId: string
  isFocused: boolean
  overflowMenuOpen?: boolean
  onOverflowMenuOpenChange?: (next: boolean) => void
  /** False while CSS hides the ⋯ trigger, so the shortcut has no menu to open. */
  canOpenOverflowMenu?: () => boolean
}

export function TabBarQuickCommandsButton({
  worktreeId,
  groupId,
  isFocused,
  overflowMenuOpen = false,
  onOverflowMenuOpenChange,
  canOpenOverflowMenu
}: TabBarQuickCommandsButtonProps): React.JSX.Element | null {
  const t = useTranslate()
  const recentId = useAppStoreEntry(
    'recentQuickCommandIdByGroup',
    groupId,
    (entry) => entry ?? null
  )
  const repos = useAppStoreKey('repos')
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const { executionHostId, hosts, refreshRemoteHost, remoteHostLoadFailed, remoteHostPending } =
    useTerminalQuickCommandHosts(worktreeId)
  const confirm = useConfirmationDialog()
  const [target, setTarget] = useState<QuickCommandTerminal | null>(null)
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
    return { repoCommands: repoList, globalCommands: globalList }
  }, [executionHostId, hosts, projectHostSetupProjection.setups, repoId])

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
      : noopOverflowOpenChange,
    canOpen: canOpenOverflowMenu
  })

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

  const handleRun = (entry: HostedTerminalQuickCommand): boolean =>
    runQuickCommandInNewTab({
      command: entry.command,
      worktreeId,
      groupId,
      historyId: entry.key
    })
  const editorPromptMaxLength = useAppStoreWithHostStatuses((_state, statuses) =>
    editor ? getTerminalQuickCommandHostPromptMaxLength(statuses, editor.hostId) : undefined
  )
  // The dialog stays on screen while it closes, after `editor` is cleared.
  const editorRepos = getQuickCommandScopeRepos(repos, editor?.hostId ?? LOCAL_EXECUTION_HOST_ID)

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
          onMenuOpen={() => {
            setTarget(captureQuickCommandTerminal(worktreeId, groupId))
            refreshRemoteHost()
          }}
          onRunInTerminal={
            target
              ? (command) => {
                  const sent = sendToQuickCommandTerminal(worktreeId, groupId, target, command)
                  if (!sent) {
                    toast.error(
                      t(
                        'tabBar.quickCommands.unavailable',
                        'Could not send the command. Check the active terminal and try again.'
                      )
                    )
                  }
                  return sent
                }
              : undefined
          }
          onAddCommand={addRepoCommand}
          onEditCommand={(entry) =>
            setEditor({ mode: 'edit', command: entry.command, hostId: entry.hostId })
          }
          onDeleteCommand={(entry) => void handleDeleteCommand(entry)}
          onRunCommand={handleRun}
        />
      ) : null}
      {hasOpenedEditor ? (
        <LazyOverlayBoundary
          boundaryId="tab-bar.terminal-quick-command-dialog"
          openKey={editor !== null}
          onFail={() => setEditor(null)}
        >
          <LazyTerminalQuickCommandDialog
            fallback={null}
            open={editor !== null}
            mode={editor?.mode ?? 'add'}
            command={editor?.command ?? createTerminalQuickCommandDraft({ type: 'repo', repoId })}
            hostId={editor?.hostId}
            repos={editorRepos}
            agentPromptMaxLength={editorPromptMaxLength}
            onOpenChange={(open) => !open && setEditor(null)}
            onSave={handleSaveCommand}
            onCloseAutoFocus={() => focusFrontPane(worktreeId)}
          />
        </LazyOverlayBoundary>
      ) : null}
    </>
  )
}
