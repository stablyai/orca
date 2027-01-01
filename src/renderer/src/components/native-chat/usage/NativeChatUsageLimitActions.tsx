import type { NativeChatTurnActivity } from '#shared/native-chat/transcript/turns/native-chat-turn-activity'
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { structuredChatTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { structuredChatDisplayName } from '#shared/agent-session/view/structured-chat-row-name'
import { AgentSessionContinuationDialog } from '@/components/agent-session-continuation/AgentSessionContinuationDialog'
import { buildAgentSessionContinuationPrompt } from '#shared/agent-session/conversation-context/agent-session-continuation'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import { ClaudeSwitcherMenu } from '@/components/status-bar/accounts/ClaudeSwitcherMenu'
import { AntigravityChatSwitcherMenu } from '@/components/status-bar/accounts/AntigravityChatSwitcherMenu'
import { ProviderAccountChatButton } from '@/components/status-bar/accounts/ProviderAccountChatButton'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { NativeChatOrcaStopContext } from '@/components/native-chat/messages/notices/native-chat-orca-stop-context'
import type { NativeChatOrcaStopView } from '@/components/native-chat/messages/notices/native-chat-orca-stop-context'
import {
  nativeChatHandOffWorkspace,
  showNativeChatHandOff
} from '@/components/native-chat/pane/actions/native-chat-hand-off-workspace'
import { resolveNativeChatSessionContext } from '@/components/native-chat/pane/routing/native-chat-session-context'
import type { AgentSessionOptionsResult } from '#shared/agent-session/options/protocol/agent-session-options-result'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { SessionOptionDescriptor } from '#shared/native-chat/input/native-chat-session-options'
import { selectedNativeChatChoice } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { usageLimitModelFamily } from '#shared/agent-session/failures/agent-session-usage-limit'
import type { NativeChatStructuredViewProps } from '@/components/native-chat/native-chat-view-types'
import type { NativeChatFileLinkContext } from '@/components/native-chat/links/actions/native-chat-file-link-context'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { NativeChatDock } from '@/components/native-chat/pane/dock/NativeChatDock'
import { NativeChatUsageLimitDock } from './NativeChatUsageLimitDock'
import { useStructuredUsageLimitDockBinding } from './native-chat-usage-limit-dock-focus'
import {
  isAutomaticAccountSwitchProvider,
  useLocalSwitchableAccountEvidence
} from './native-chat-usage-limit-auto-continue-setting'
import {
  UsageLimitActionsContext,
  type UsageLimitActions
} from './native-chat-usage-limit-actions-context'

export { UsageLimitActionsContext, type UsageLimitActions }

/** The model the chat runs: its id when that names a family, else the picker's label for it. */
function chatModel(options: readonly SessionOptionDescriptor[] | undefined): string | undefined {
  const descriptor = options?.find((option) => option.id === 'model')
  const choice = descriptor && selectedNativeChatChoice(descriptor)
  return choice ? (usageLimitModelFamily(choice.value) ? choice.value : choice.label) : undefined
}

export function NativeChatUsageLimitActionsProvider({
  pane,
  directory,
  view,
  recovery,
  dock,
  children
}: {
  pane: Omit<NativeChatStructuredViewProps, 'mode'>
  directory: NativeChatFileLinkContext | null
  view: NativeChatOrcaStopView
  recovery: {
    readCurrent: boolean
    canSwitchAccount: boolean | undefined
    canSwitchAntigravityAccount?: boolean | undefined
    epoch?: string | null
    messages: readonly NativeChatMessage[]
    turnActivity?: NativeChatTurnActivity | null
    /** The chat's session options, whose model names a per-model limit. */
    optionSnapshot?: readonly SessionOptionDescriptor[]
  }
  dock: {
    shown: boolean
    composerShown: boolean
    answerablePrompt: boolean
    rootRef: RefObject<HTMLDivElement | null>
    questionAnswerInputRef: RefObject<HTMLTextAreaElement | null>
    focusComposer: () => void
  }
  children: ReactNode
}): React.JSX.Element {
  const { messages } = recovery
  const { joinTo, scopeKey, focusController } = useStructuredUsageLimitDockBinding(
    pane,
    recovery.epoch,
    dock.composerShown,
    dock.answerablePrompt,
    dock.rootRef,
    dock.questionAnswerInputRef,
    dock.focusComposer
  )
  const loading = !recovery.readCurrent
  const canSwitchAccount = recovery.canSwitchAccount
  const active = view.usageLimitTurnItemId !== null
  const hasUsageLimitStop = active || view.usageLimitCut != null
  const switchProvider = isAutomaticAccountSwitchProvider(pane.agent) ? pane.agent : null
  const canAutoSwitch = useLocalSwitchableAccountEvidence({
    enabled:
      hasUsageLimitStop &&
      pane.isVisible &&
      pane.target.kind === 'local' &&
      !view.wslDistro &&
      !isWslUncPath(directory?.worktreePath ?? ''),
    provider: switchProvider
  })
  const hostId = executionHostIdForStructuredTarget(pane.target)
  const intentKey = JSON.stringify([
    hostId,
    pane.sessionId,
    pane.agent,
    recovery.epoch,
    view.usageLimitTurnItemId,
    recovery.readCurrent,
    pane.isVisible
  ])
  const intent = useRef<{ key: string; pending: boolean } | null>(null)
  const [preparing, setPreparing] = useState<string | null>(null)
  const [prepared, setPrepared] = useState<{
    key: string
    request: AgentSessionContinuationRequest
  } | null>(null)
  useLayoutEffect(() => {
    const current = { key: intentKey, pending: false }
    intent.current = current
    setPreparing(null)
    setPrepared(null)
    return () => {
      if (intent.current === current) {
        intent.current = null
      }
    }
  }, [intentKey])
  const handOffPreparing = preparing === intentKey
  const disabled = loading || handOffPreparing
  const chatTab = useAppStoreKey('unifiedTabsByWorktree', (unifiedTabsByWorktree) =>
    directory
      ? structuredChatTabById(unifiedTabsByWorktree, directory.worktreeId, pane.tabId)
      : undefined
  )
  const chatNaming = useStructuredChatTabNaming(chatTab)
  const request = prepared?.key === intentKey ? prepared.request : null
  const canHandOff =
    hasUsageLimitStop &&
    pane.isVisible &&
    recovery.epoch &&
    directory &&
    isTuiAgent(pane.agent) &&
    directory.runtimeEnvironmentId ===
      (pane.target.kind === 'environment' ? pane.target.environmentId : null)
  const stillSwitchable = useCallback(
    async (canSwitch: (result: AgentSessionOptionsResult) => boolean): Promise<boolean> => {
      const current = intent.current
      if (!current || !active) {
        return false
      }
      const result = await callStructuredAgentSession(pane.target, 'agentSession.options', {
        sessionId: pane.sessionId
      })
      return intent.current === current && canSwitch(result)
    },
    [active, pane.sessionId, pane.target]
  )
  const account = useMemo<ReactNode>(() => {
    if (
      pane.agent === 'antigravity' &&
      hasUsageLimitStop &&
      pane.isVisible &&
      recovery.canSwitchAntigravityAccount
    ) {
      if (!active) {
        return <ProviderAccountChatButton provider="antigravity" target={pane.target} disabled />
      }
      return (
        <AntigravityChatSwitcherMenu
          key={hostId}
          chatAction={{
            target: pane.target,
            canSwitch: () =>
              stillSwitchable((result) => result.canSwitchAntigravityAccount === true)
          }}
        />
      )
    }
    if (pane.agent === 'claude' && hasUsageLimitStop && pane.isVisible) {
      if (canSwitchAccount === undefined) {
        return <ProviderAccountChatButton provider="claude" target={pane.target} disabled busy />
      }
      if (canSwitchAccount) {
        if (!active) {
          return <ProviderAccountChatButton provider="claude" target={pane.target} disabled />
        }
        return (
          <ClaudeSwitcherMenu
            key={hostId}
            claude={null}
            iconOnly
            chatAction={{
              target: pane.target,
              canSwitch: () => stillSwitchable((result) => result.canSwitchAccount === true)
            }}
          />
        )
      }
    }
    return null
  }, [
    active,
    canSwitchAccount,
    hasUsageLimitStop,
    hostId,
    pane.agent,
    pane.isVisible,
    pane.target,
    recovery.canSwitchAntigravityAccount,
    stillSwitchable
  ])
  const openHandOff = useCallback(async (): Promise<void> => {
    const usageLimitTurnItemId = view.usageLimitTurnItemId
    if (
      !usageLimitTurnItemId ||
      !canHandOff ||
      !directory ||
      !recovery.epoch ||
      !isTuiAgent(pane.agent)
    ) {
      return
    }
    const current = intent.current
    if (!current || current.pending) {
      return
    }
    current.pending = true
    setPreparing(current.key)
    const usageLimitResetsAt =
      view.usageLimitCut?.turnItemId === usageLimitTurnItemId
        ? view.usageLimitCut.resetsAt
        : undefined
    const context = await resolveNativeChatSessionContext({
      target: pane.target,
      sessionId: pane.sessionId,
      worktreeId: directory.worktreeId,
      epoch: recovery.epoch,
      messages
    })
    if (intent.current !== current) {
      return
    }
    setPreparing(null)
    if (!context) {
      current.pending = false
      return
    }
    const source = {
      sourceKind: 'chat' as const,
      sourceAgent: pane.agent,
      sourceTitle:
        structuredChatDisplayName(
          chatTab?.customLabel,
          chatNaming.name,
          chatTab?.label ?? '',
          chatNaming.userNamed ? 'user' : undefined
        ) || undefined,
      // The folder the chat runs in, which its transcript's relative paths name.
      sourceWorkingDirectory: directory.pathBase ?? directory.worktreePath,
      ...context
    }
    if (buildAgentSessionContinuationPrompt(source, 'focused')) {
      setPrepared({
        key: current.key,
        request: {
          source,
          ...nativeChatHandOffWorkspace(directory, pane.tabId, pane.groupId),
          launchSource: 'native_chat',
          avoidSourceAgent: true,
          replacedSessionId: pane.sessionId,
          cancelUsageLimitContinue: {
            target: pane.target,
            sessionId: pane.sessionId,
            turnItemId: usageLimitTurnItemId,
            ...(usageLimitResetsAt !== undefined ? { resetsAt: usageLimitResetsAt } : {})
          }
        }
      })
    } else {
      current.pending = false
    }
  }, [
    canHandOff,
    directory,
    pane.agent,
    pane.groupId,
    pane.sessionId,
    pane.tabId,
    pane.target,
    recovery.epoch,
    chatTab,
    chatNaming,
    messages,
    view.usageLimitCut,
    view.usageLimitTurnItemId
  ])
  const actions = useMemo<UsageLimitActions>(
    () => ({
      account,
      canAutoSwitch,
      showAutoSwitchLabel: pane.agent === 'codex',
      agent: pane.agent,
      disabled,
      preparing: handOffPreparing,
      ...(canHandOff || (loading && isTuiAgent(pane.agent))
        ? {
            handOff: () => {
              void openHandOff()
            }
          }
        : {})
    }),
    [
      account,
      canAutoSwitch,
      canHandOff,
      disabled,
      handOffPreparing,
      loading,
      openHandOff,
      pane.agent
    ]
  )
  const stopView = useMemo(
    () => ({
      ...view,
      continueUsageLimit: (hadFocus?: boolean) => {
        intent.current = { key: intentKey, pending: false }
        setPreparing(null)
        setPrepared(null)
        view.continueUsageLimit(hadFocus)
      }
    }),
    [intentKey, view]
  )
  return (
    <UsageLimitActionsContext.Provider value={actions}>
      <NativeChatOrcaStopContext.Provider value={stopView}>
        <NativeChatDock
          shown={dock.shown}
          active={pane.isVisible}
          keepFloatingTerminalTriggerClear={pane.isVisible}
        >
          <NativeChatUsageLimitDock
            messages={messages}
            agentName={structuredAgentLabel(pane.agent)}
            model={chatModel(recovery.optionSnapshot)}
            agentWait={recovery.turnActivity?.retry?.usageLimit}
            joinTo={joinTo}
            scopeKey={scopeKey}
            focusController={focusController}
          >
            {children}
          </NativeChatUsageLimitDock>
        </NativeChatDock>
      </NativeChatOrcaStopContext.Provider>
      {request ? (
        <AgentSessionContinuationDialog
          open
          request={request}
          onOpenChange={(open) => {
            if (!open) {
              intent.current = { key: intentKey, pending: false }
              setPrepared(null)
            }
          }}
          onStarted={() => showNativeChatHandOff(request.worktreeId, directory?.worktreeId)}
        />
      ) : null}
    </UsageLimitActionsContext.Provider>
  )
}
