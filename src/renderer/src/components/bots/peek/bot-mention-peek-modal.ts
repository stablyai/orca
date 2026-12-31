// Modal request and focus-restoration state for the bot mention quick-peek lightbox.
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

export type BotMentionPeekRequest = {
  botId: string
  hostId: ExecutionHostId
  chatId?: string
}

const MAX_BACK_STACK = 10

let savedReturnFocus: HTMLElement | null = null
let backStack: BotMentionPeekRequest[] = []

function isValidHostId(value: unknown): value is ExecutionHostId {
  return (
    typeof value === 'string' &&
    (value === LOCAL_EXECUTION_HOST_ID || parseExecutionHostId(value) !== null)
  )
}

export function readBotMentionPeekRequest(
  modalData: Record<string, unknown>
): BotMentionPeekRequest | null {
  const botId = typeof modalData.botId === 'string' ? modalData.botId : ''
  const hostId = modalData.hostId
  const chatId =
    typeof modalData.chatId === 'string' && modalData.chatId.length > 0
      ? modalData.chatId
      : undefined
  if (!botId || !isValidHostId(hostId)) {
    return null
  }
  return { botId, hostId, ...(chatId ? { chatId } : {}) }
}

function sameRequest(a: BotMentionPeekRequest, b: BotMentionPeekRequest): boolean {
  return a.botId === b.botId && a.hostId === b.hostId && a.chatId === b.chatId
}

/** Opens the quick-peek lightbox for a mentioned bot without switching workspace or tab context. */
export function openBotMentionPeek(
  request: BotMentionPeekRequest,
  options?: { returnFocusTo?: HTMLElement | null }
): void {
  const state = useAppStore.getState()
  if (state.activeModal === 'bot-mention-peek') {
    const current = readBotMentionPeekRequest(state.modalData)
    if (current && !sameRequest(current, request)) {
      backStack = [...backStack.slice(-(MAX_BACK_STACK - 1)), current]
    }
  } else {
    backStack = []
    savedReturnFocus =
      options?.returnFocusTo ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null)
  }
  appStoreActions.openModal('bot-mention-peek', {
    botId: request.botId,
    hostId: request.hostId,
    ...(request.chatId ? { chatId: request.chatId } : {})
  })
}

export function hasBotMentionPeekBack(): boolean {
  return backStack.length > 0
}

export function stepBackBotMentionPeek(): void {
  const previous = backStack.at(-1)
  if (!previous) {
    return
  }
  backStack = backStack.slice(0, -1)
  appStoreActions.openModal('bot-mention-peek', {
    botId: previous.botId,
    hostId: previous.hostId,
    ...(previous.chatId ? { chatId: previous.chatId } : {})
  })
}

export function takeBotMentionPeekReturnFocus(): HTMLElement | null {
  const target = savedReturnFocus
  savedReturnFocus = null
  backStack = []
  return target
}
