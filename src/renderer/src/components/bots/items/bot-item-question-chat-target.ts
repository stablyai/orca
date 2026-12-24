import { create } from 'zustand'
import { useCallback } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'

export type BotItemQuestionChatTarget = {
  hostId: ExecutionHostId
  sessionId: string
  workspaceId: string
  itemUid: string
  questionId: string
  requestId: number
}

export const useBotItemQuestionChatTarget = create<{
  target: BotItemQuestionChatTarget | null
  claimed: boolean
}>()(() => ({ target: null, claimed: false }))

let latestRequest = 0
let stopOwnershipWatch: (() => void) | undefined

export function cancelBotItemQuestionOpen(): void {
  latestRequest += 1
  stopOwnershipWatch?.()
  stopOwnershipWatch = undefined
  useBotItemQuestionChatTarget.setState({ target: null, claimed: false })
}

export function beginBotItemQuestionOpen(): number {
  cancelBotItemQuestionOpen()
  return latestRequest
}

export function isCurrentBotItemQuestionOpen(requestId: number): boolean {
  return requestId === latestRequest
}

export function targetBotItemQuestion(target: BotItemQuestionChatTarget): void {
  if (!isCurrentBotItemQuestionOpen(target.requestId)) {
    return
  }
  stopOwnershipWatch?.()
  useBotItemQuestionChatTarget.setState({ target, claimed: false })
  const checkOwner = (): void => {
    if (
      useBotItemQuestionChatTarget.getState().target === target &&
      (!isWorkspaceOwnedByThisWindow(target.workspaceId, target.hostId) ||
        !isTabOwnedByThisWindow(
          target.workspaceId,
          structuredAgentSessionTabId(target.sessionId),
          target.hostId
        ))
    ) {
      cancelBotItemQuestionOpen()
    }
  }
  stopOwnershipWatch = subscribeWindowOwnershipSnapshot(checkOwner)
  checkOwner()
  setTimeout(() => {
    const state = useBotItemQuestionChatTarget.getState()
    if (state.target === target && !state.claimed) {
      consumeBotItemQuestion(target)
      toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
    }
  }, 30_000)
}

export function claimBotItemQuestion(target: BotItemQuestionChatTarget): void {
  if (useBotItemQuestionChatTarget.getState().target === target) {
    useBotItemQuestionChatTarget.setState({ claimed: true })
  }
}

export function consumeBotItemQuestion(target: BotItemQuestionChatTarget): void {
  if (useBotItemQuestionChatTarget.getState().target === target) {
    stopOwnershipWatch?.()
    stopOwnershipWatch = undefined
    useBotItemQuestionChatTarget.setState({ target: null })
  }
}

export function consumeBotItemQuestionInChat(
  hostId: ExecutionHostId | undefined,
  workspaceId: string | undefined,
  sessionId: string | null
): void {
  const target = useBotItemQuestionChatTarget.getState().target
  if (
    target &&
    target.hostId === hostId &&
    target.workspaceId === workspaceId &&
    target.sessionId === sessionId
  ) {
    cancelBotItemQuestionOpen()
  }
}

export function useQuestionAwareNavigation(
  abort: () => void,
  {
    visible,
    hostId,
    workspaceId,
    sessionId
  }: {
    visible: boolean
    hostId: ExecutionHostId | undefined
    workspaceId: string | undefined
    sessionId: string | null
  }
): () => void {
  return useCallback(() => {
    if (visible) {
      consumeBotItemQuestionInChat(hostId, workspaceId, sessionId)
    }
    abort()
  }, [abort, hostId, sessionId, visible, workspaceId])
}
