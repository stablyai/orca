import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { structuredChatTabById } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { useStructuredChatTabNaming } from '@/runtime/native-chat/naming/structured-conversation-name'
import { structuredChatDisplayName } from '#shared/agent-session/view/structured-chat-row-name'
import { AgentSessionContinuationDialog } from '@/components/agent-session-continuation/AgentSessionContinuationDialog'
import { buildAgentSessionContinuationPrompt } from '#shared/agent-session/conversation-context/agent-session-continuation'
import type { AgentSessionContinuationRequest } from '#shared/agent-session/conversation-context/agent-session-continuation'
import type { AgentSessionContinuationContext } from '#shared/agent-session/agent-session-wire'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { supportsStructuredAgentSessionContinuationContext } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { buildAgentSessionHandoffContext } from '#shared/native-chat/transcript/agent-session-handoff-context'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import type { NativeChatFileLinkContext } from '../../links/actions/native-chat-file-link-context'
import { nativeChatHandOffWorkspace, showNativeChatHandOff } from './native-chat-hand-off-workspace'

export type NativeChatHandOff = {
  /** This chat can seed another agent from its owning workspace. */
  available: boolean
  preparing: boolean
  open: () => void
  /** Drops a pending or open hand-off, e.g. when the conversation it describes moves on. */
  reset: () => void
  dialog: ReactNode
}

/** The conversation as its host saved it; null from a host that can't say, or not in time. */
function readHandOffContext(
  target: NativeChatStructuredViewProps['target'],
  chat: { sessionId: string; workspaceId: string; epoch: string },
  isCurrent: () => boolean
): Promise<AgentSessionContinuationContext | null> {
  return withTimeout(
    (async () => {
      if (!(await supportsStructuredAgentSessionContinuationContext(target)) || !isCurrent()) {
        return null
      }
      return callStructuredAgentSession(target, 'agentSession.continuationContext', {
        sessionId: chat.sessionId,
        workspaceId: chat.workspaceId,
        expectedCursor: { epoch: chat.epoch, sequence: 0 }
      })
    })(),
    30_000,
    null
  )
}

/** What the next agent starts from: the host's saved conversation, or the messages shown here. */
function handOffSource({
  agent,
  title,
  directory,
  context,
  messages
}: {
  agent: TuiAgent
  title: string | undefined
  directory: NativeChatFileLinkContext
  context: AgentSessionContinuationContext | null
  messages: readonly NativeChatMessage[]
}): AgentSessionContinuationRequest['source'] {
  const saved = context?.status === 'current' && typeof context.capturedText === 'string'
  return {
    sourceKind: 'chat',
    sourceAgent: agent,
    sourceTitle: title,
    // The folder the chat runs in, which its transcript's relative paths name.
    sourceWorkingDirectory: directory.pathBase ?? directory.worktreePath,
    transcriptPath: saved ? context.transcriptPath : undefined,
    capturedText: saved ? (context.capturedText ?? '') : buildAgentSessionHandoffContext(messages)
  }
}

export function useNativeChatHandOff({
  pane,
  directory,
  readMessages,
  epoch,
  focusComposer
}: {
  pane: Pick<
    NativeChatStructuredViewProps,
    'tabId' | 'groupId' | 'sessionId' | 'target' | 'agent' | 'isVisible'
  >
  directory: NativeChatFileLinkContext | null
  readMessages: () => readonly NativeChatMessage[]
  epoch: string | null
  focusComposer: () => void
}): NativeChatHandOff {
  const intentKey = JSON.stringify([
    executionHostIdForStructuredTarget(pane.target),
    pane.sessionId,
    pane.agent,
    pane.isVisible,
    epoch,
    directory
  ])
  const operationSerial = useRef(0)
  type Attempt = { key: string; operation: number } & (
    | { phase: 'preparing' }
    | { phase: 'prepared'; request: AgentSessionContinuationRequest }
  )
  const active = useRef<Attempt | null>(null)
  const [attempt, setAttempt] = useState<Attempt | null>(null)
  const retire = useCallback(() => {
    active.current = null
    setAttempt(null)
  }, [])
  useLayoutEffect(() => {
    retire()
    return () => {
      retire()
    }
  }, [intentKey, retire])
  const chatTab = useAppStoreKey('unifiedTabsByWorktree', (unifiedTabsByWorktree) =>
    directory
      ? structuredChatTabById(unifiedTabsByWorktree, directory.worktreeId, pane.tabId)
      : undefined
  )
  const chatNaming = useStructuredChatTabNaming(chatTab)
  const currentAttempt = attempt === active.current && attempt?.key === intentKey ? attempt : null
  const request = currentAttempt?.phase === 'prepared' ? currentAttempt.request : null
  // The dialog launches in the chat's workspace, so it must be the same host the chat runs on.
  const available = Boolean(
    pane.isVisible &&
    epoch &&
    directory &&
    isTuiAgent(pane.agent) &&
    directory.runtimeEnvironmentId ===
      (pane.target.kind === 'environment' ? pane.target.environmentId : null)
  )
  const prepare = useCallback(async (): Promise<void> => {
    if (!available || !directory || !epoch || !isTuiAgent(pane.agent)) {
      return
    }
    if (active.current) {
      return
    }
    const current: Attempt = {
      key: intentKey,
      operation: ++operationSerial.current,
      phase: 'preparing'
    }
    active.current = current
    setAttempt(current)
    const messages = readMessages()
    const context = await readHandOffContext(
      pane.target,
      { sessionId: pane.sessionId, workspaceId: directory.worktreeId, epoch },
      () => active.current === current && current.phase === 'preparing'
    )
    if (active.current !== current || current.phase !== 'preparing') {
      return
    }
    if (context?.status === 'superseded') {
      retire()
      return
    }
    const source = handOffSource({
      agent: pane.agent,
      title:
        structuredChatDisplayName(
          chatTab?.customLabel,
          chatNaming.name,
          chatTab?.label ?? '',
          chatNaming.userNamed ? 'user' : undefined
        ) || undefined,
      directory,
      context,
      messages
    })
    if (buildAgentSessionContinuationPrompt(source, 'focused')) {
      const prepared: Attempt = {
        ...current,
        phase: 'prepared',
        request: {
          source,
          ...nativeChatHandOffWorkspace(directory, pane.tabId, pane.groupId),
          launchSource: 'native_chat'
        }
      }
      active.current = prepared
      setAttempt(prepared)
    } else {
      retire()
      toast.error(
        translate(
          'components.agentSessionContinuation.noContext',
          'No session context is available to continue in a new session.'
        )
      )
      focusComposer()
    }
  }, [
    available,
    intentKey,
    retire,
    epoch,
    focusComposer,
    directory,
    pane.agent,
    pane.groupId,
    pane.sessionId,
    pane.tabId,
    pane.target,
    chatTab,
    chatNaming,
    readMessages
  ])
  const open = useCallback(() => {
    void prepare()
  }, [prepare])
  return {
    available,
    preparing: currentAttempt?.phase === 'preparing',
    open,
    reset: retire,
    dialog: currentAttempt ? (
      <AgentSessionContinuationDialog
        key={currentAttempt.operation}
        open
        request={request}
        onOpenChange={(isOpen) => {
          if (!isOpen && active.current === currentAttempt) {
            retire()
          }
        }}
        onCancelAutoFocus={focusComposer}
        onStarted={() => showNativeChatHandOff(request?.worktreeId, directory?.worktreeId)}
      />
    ) : null
  }
}
