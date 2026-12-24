import { create } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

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

export function cancelBotItemQuestionOpen(): void {
  latestRequest += 1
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
  useBotItemQuestionChatTarget.setState({ target, claimed: false })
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
    useBotItemQuestionChatTarget.setState({ target: null })
  }
}
