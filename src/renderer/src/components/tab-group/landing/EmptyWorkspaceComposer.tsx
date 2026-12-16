import { useMemo, useRef, useState } from 'react'
import { FolderGit2, FolderOpen, GitBranch, Terminal } from 'lucide-react'
import { NativeChatComposer } from '@/components/native-chat/composer/NativeChatComposer'
import { NativeChatPaneFileDropSurface } from '@/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { useNativeChatStoreAppearanceStyle } from '@/components/native-chat/appearance/use-native-chat-store-appearance-style'
import { NATIVE_CHAT_APPEARANCE_ROOT_CLASS } from '@/components/native-chat/appearance/native-chat-appearance-style'
import { useNativeChatComposerError } from '@/components/native-chat/composer/controls/use-native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'
import {
  currentDraftScope,
  nativeChatLaunchPromptDraftScopeKey
} from '@/components/native-chat/drafts/native-chat-launch-draft-source'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { cn } from '@/lib/class-names'
import { showClientCreationActionError } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import { resolveWorktreeBranchLabel } from '@/lib/workspace/display/worktree-default-display-name'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { openNewTerminalTabInWorkspace } from '@/store/terminals/tabs/creation/terminal-active-workspace-creation'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import logo from '../../../../../../resources/logo.svg'
import { PaneCard } from '../panel/PaneCard'
import { SplitPaneLanding } from './SplitPaneLanding'
import { launchEmptyWorkspaceChat } from './launch-empty-workspace-chat'
import { useEmptyWorkspaceChatOptions } from './use-empty-workspace-chat-options'

type Props = { worktreeId: string; groupId: string }

const idle = {
  working: false,
  prompt: false,
  background: false,
  sending: false,
  retry: false
} as const

export function EmptyWorkspaceComposer({ worktreeId, groupId }: Props): React.JSX.Element {
  const t = useTranslate()
  const appearance = useNativeChatStoreAppearanceStyle()
  const { agent, executionHostId, sessionOptions, surface, snapshot, harnessSwitch, loading } =
    useEmptyWorkspaceChatOptions(worktreeId)
  const worktree = useWorktreeById(worktreeId, executionHostId)
  const repo = useRepoById(worktree?.repoId ?? null)
  const branch = worktree && resolveWorktreeBranchLabel(worktree)
  // The workspace owns the draft even when the user changes agents before sending.
  const scope = currentDraftScope(
    nativeChatLaunchPromptDraftScopeKey(worktreeId, 'empty-workspace', executionHostId)
  )
  const { composerError, reportComposerError } = useNativeChatComposerError(idle, scope)
  const pending = useRef(false)
  const [launching, setLaunching] = useState(false)
  const transport = useMemo<NativeChatStructuredComposerTransport | null>(() => {
    const target = structuredAgentSessionTargetForHost(executionHostId)
    if (!agent || !executionHostId || !target) {
      return null
    }
    return {
      sessionId: scope,
      worktreeId,
      runtime: target.kind === 'environment' ? 'remote' : 'local',
      runtimeEnvironmentId: target.kind === 'environment' ? target.environmentId : null,
      attachmentStagingScope: scope,
      capturePresentation: () => () => true,
      dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
      optionsSurface: surface,
      optionSnapshot: snapshot,
      harnessSwitch,
      onError: reportComposerError,
      send: (...message) => {
        if (pending.current) {
          return false
        }
        pending.current = true
        setLaunching(true)
        return launchEmptyWorkspaceChat(
          { worktreeId, groupId, scope, agent, executionHostId, sessionOptions },
          ...message
        ).finally(() => {
          pending.current = false
          setLaunching(false)
        })
      }
    }
  }, [
    agent,
    executionHostId,
    groupId,
    harnessSwitch,
    reportComposerError,
    scope,
    sessionOptions,
    snapshot,
    surface,
    worktreeId
  ])

  if (!agent || !transport) {
    return loading ? (
      <div className="absolute inset-0 grid place-items-center text-sm text-muted-foreground">
        {t('auto.components.tab.bar.QuickLaunchButton.agentsLoading', 'Loading agents')}
      </div>
    ) : (
      <SplitPaneLanding
        worktreeId={worktreeId}
        groupId={groupId}
        autoFocus={false}
        onClosePane={undefined}
      />
    )
  }

  return (
    <PaneCard className="absolute inset-0">
      <NativeChatPaneFileDropSurface className="relative flex min-h-0 flex-1 flex-col">
        <div
          data-native-chat-root="true"
          data-native-chat-scheme={appearance.colorScheme}
          style={appearance}
          className={cn(
            NATIVE_CHAT_APPEARANCE_ROOT_CLASS,
            appearance.colorScheme === 'dark' && 'nc-d',
            appearance.colorScheme === 'light' && 'nc-l',
            'scrollbar-sleek flex min-h-0 flex-1 flex-col items-center justify-center-safe overflow-y-auto pt-4 pb-12'
          )}
        >
          <img
            src={logo}
            alt=""
            className="mb-4 h-9 w-12 shrink-0 object-contain invert dark:invert-0"
          />
          <h2 className="max-w-full px-3 text-center text-2xl font-semibold wrap-anywhere text-chat-foreground-strong">
            {t('components.native-chat.state.empty.title', 'Start a chat with {{value0}}', {
              value0: structuredAgentLabel(agent)
            })}
          </h2>
          {repo && (
            <div className="mt-2 mb-4 flex max-w-full items-center gap-2 px-3 text-sm text-chat-foreground-faint">
              <FolderGit2 className="size-3.5 shrink-0" />
              <span className="truncate">{repo.displayName}</span>
              {branch && (
                <>
                  <span>/</span>
                  <GitBranch className="size-3.5 shrink-0" />
                  <span className="truncate">{branch}</span>
                </>
              )}
            </div>
          )}
          <div className="w-full max-w-3xl shrink-0">
            <NativeChatComposer
              key={scope}
              terminalTabId={scope}
              paneKey={scope}
              draftScopeKey={scope}
              targetPtyId={null}
              agent={agent}
              canSend={!launching}
              structuredTransport={transport}
              notices={
                composerError ? [{ key: 'composer-error', kind: 'error', ...composerError }] : []
              }
              workspacePending
            />
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-3 text-chat-foreground-faint">
            <Button
              variant="ghost"
              size="sm"
              disabled={launching}
              onClick={() => {
                void openNewTerminalTabInWorkspace(useAppStore.getState, worktreeId, groupId).catch(
                  showClientCreationActionError
                )
              }}
            >
              <Terminal className="size-4" />
              {t('auto.components.tab.bar.TabBar.d364f3c8d4', 'New Terminal')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={launching}
              onClick={() => appStoreActions.openModal('quick-open')}
            >
              <FolderOpen className="size-4" />
              {t('auto.components.tab.bar.TabBarCreateEntry.25dc1cd653', 'Open file')}
            </Button>
          </div>
        </div>
      </NativeChatPaneFileDropSurface>
    </PaneCard>
  )
}
