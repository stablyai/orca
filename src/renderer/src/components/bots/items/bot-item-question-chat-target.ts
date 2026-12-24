import { create } from 'zustand'
import { useCallback, useContext } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { NativeChatViewTabContext } from '@/components/native-chat/pane/ownership/native-chat-view-memory'

export type BotItemQuestionChatTarget = {
  hostId: ExecutionHostId
  sessionId: string
  tabId?: string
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
let targetTimeout: ReturnType<typeof setTimeout> | undefined
let ownershipLoss: { target: BotItemQuestionChatTarget; release: () => void } | undefined
let questionHistory:
  | { target: BotItemQuestionChatTarget; finish: (landed: boolean) => void }
  | undefined
let questionResource: { target: BotItemQuestionChatTarget; dispose: () => void } | undefined

export function retainQuestionResource(
  target: BotItemQuestionChatTarget,
  dispose: () => void
): () => void {
  questionResource?.dispose()
  const resource = { target, dispose }
  questionResource = resource
  return () => {
    if (questionResource === resource) {
      questionResource = undefined
    }
  }
}

function disposeQuestionResource(): void {
  const resource = questionResource
  questionResource = undefined
  resource?.dispose()
}

export function beginQuestionHistory(
  target: BotItemQuestionChatTarget,
  begin: () => (landed: boolean) => void
): void {
  if (questionHistory?.target === target) {
    return
  }
  questionHistory?.finish(false)
  questionHistory = { target, finish: begin() }
}

export function finishQuestionHistory(target: BotItemQuestionChatTarget, landed: boolean): void {
  if (questionHistory?.target !== target) {
    return
  }
  const current = questionHistory
  questionHistory = undefined
  current.finish(landed)
}

export function onQuestionOwnershipLoss(
  target: BotItemQuestionChatTarget,
  release: () => void
): () => void {
  const entry = { target, release }
  ownershipLoss = entry
  return () => {
    if (ownershipLoss === entry) {
      ownershipLoss = undefined
    }
  }
}

export function questionOwnershipUnavailable(requestId: number): void {
  if (!isCurrentBotItemQuestionOpen(requestId)) {
    return
  }
  const target = useBotItemQuestionChatTarget.getState().target
  if (target && ownershipLoss?.target === target) {
    ownershipLoss.release()
  }
  if (!isCurrentBotItemQuestionOpen(requestId)) {
    return
  }
  const completion = target ? completeBotItemQuestionFailure(target) : cancelQuestion()
  if (completion !== null && isCurrentBotItemQuestionOpen(completion)) {
    toast.info(translate('sidebar.windowMarker.inAnotherWindow', 'In another window'))
  }
}

function cancelQuestion(): number {
  latestRequest += 1
  const token = latestRequest
  disposeQuestionResource()
  clearTimeout(targetTimeout)
  targetTimeout = undefined
  stopOwnershipWatch?.()
  stopOwnershipWatch = undefined
  useBotItemQuestionChatTarget.setState({ target: null, claimed: false })
  return token
}

export function cancelBotItemQuestionOpen(): void {
  cancelQuestion()
}

export function completeBotItemQuestionFailure(target: BotItemQuestionChatTarget): number | null {
  if (useBotItemQuestionChatTarget.getState().target !== target) {
    return null
  }
  return cancelQuestion()
}

export function beginBotItemQuestionOpen(): number {
  return cancelQuestion()
}

export function isCurrentBotItemQuestionOpen(requestId: number): boolean {
  return requestId === latestRequest
}

export function targetBotItemQuestion(target: BotItemQuestionChatTarget): void {
  if (!isCurrentBotItemQuestionOpen(target.requestId)) {
    return
  }
  if (questionResource && questionResource.target !== target) {
    disposeQuestionResource()
  }
  stopOwnershipWatch?.()
  clearTimeout(targetTimeout)
  targetTimeout = undefined
  useBotItemQuestionChatTarget.setState({ target, claimed: false })
  const checkOwner = (): void => {
    if (
      useBotItemQuestionChatTarget.getState().target === target &&
      (!isWorkspaceOwnedByThisWindow(target.workspaceId, target.hostId) ||
        !isTabOwnedByThisWindow(
          target.workspaceId,
          target.tabId ?? structuredAgentSessionTabId(target.sessionId),
          target.hostId
        ))
    ) {
      questionOwnershipUnavailable(target.requestId)
    }
  }
  stopOwnershipWatch = subscribeWindowOwnershipSnapshot(checkOwner)
  checkOwner()
  if (useBotItemQuestionChatTarget.getState().target !== target) {
    return
  }
  const timeout = setTimeout(() => {
    if (targetTimeout !== timeout) {
      return
    }
    targetTimeout = undefined
    const state = useBotItemQuestionChatTarget.getState()
    if (state.target === target && !state.claimed) {
      consumeBotItemQuestion(target)
      if (isCurrentBotItemQuestionOpen(target.requestId)) {
        toast.info(translate('nativeChat.linkedMessageMissing', "Couldn't find that message."))
      }
    }
  }, 30_000)
  targetTimeout = timeout
}

export function claimBotItemQuestion(target: BotItemQuestionChatTarget): void {
  if (useBotItemQuestionChatTarget.getState().target === target) {
    useBotItemQuestionChatTarget.setState({ claimed: true })
  }
}

export function consumeBotItemQuestion(target: BotItemQuestionChatTarget): void {
  if (useBotItemQuestionChatTarget.getState().target === target) {
    disposeQuestionResource()
    clearTimeout(targetTimeout)
    targetTimeout = undefined
    stopOwnershipWatch?.()
    stopOwnershipWatch = undefined
    useBotItemQuestionChatTarget.setState({ target: null })
  }
}

export function consumeBotItemQuestionInChat(
  hostId: ExecutionHostId | undefined,
  workspaceId: string | undefined,
  sessionId: string | null,
  tabId?: string
): void {
  const target = useBotItemQuestionChatTarget.getState().target
  if (
    target &&
    target.hostId === hostId &&
    target.workspaceId === workspaceId &&
    target.sessionId === sessionId &&
    (!target.tabId || target.tabId === tabId)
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
  const { tabId } = useContext(NativeChatViewTabContext) ?? {}
  return useCallback(() => {
    if (visible) {
      consumeBotItemQuestionInChat(hostId, workspaceId, sessionId, tabId)
    }
    abort()
  }, [abort, hostId, sessionId, tabId, visible, workspaceId])
}
