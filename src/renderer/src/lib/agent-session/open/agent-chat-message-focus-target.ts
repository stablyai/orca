import { create } from 'zustand'

export const DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS = 6_000

export type AgentChatMessageFocusTarget = {
  sessionId: string
  messageId: string
  /** Aborted when this focus request expires, is cancelled, or is superseded before landing. */
  signal: AbortSignal
  settle: (scrolledToMessage: boolean) => void
}

export const useAgentChatMessageFocusTarget = create<{
  target: AgentChatMessageFocusTarget | null
}>()(() => ({ target: null }))

export type PendingAgentChatMessageFocus = {
  promise: Promise<boolean>
  cancel: () => void
}

/** Registers a one-shot message scroll-and-highlight request for a chat session. Supersedes any
 *  prior pending request and bounds waiting so callers always receive a settled boolean. */
export function requestAgentChatMessageFocus(
  sessionId: string,
  messageId: string,
  timeoutMs = DEFAULT_MESSAGE_FOCUS_TIMEOUT_MS
): PendingAgentChatMessageFocus {
  useAgentChatMessageFocusTarget.getState().target?.settle(false)

  const controller = new AbortController()
  let resolved = false
  let resolvePromise!: (value: boolean) => void
  const promise = new Promise<boolean>((resolve) => {
    resolvePromise = resolve
  })

  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = (scrolledToMessage: boolean): void => {
    if (resolved) {
      return
    }
    resolved = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (useAgentChatMessageFocusTarget.getState().target === target) {
      useAgentChatMessageFocusTarget.setState({ target: null })
    }
    if (!scrolledToMessage) {
      controller.abort()
    }
    resolvePromise(scrolledToMessage)
  }

  const target: AgentChatMessageFocusTarget = {
    sessionId,
    messageId,
    signal: controller.signal,
    settle
  }
  useAgentChatMessageFocusTarget.setState({ target })
  timer = setTimeout(() => settle(false), timeoutMs)

  return {
    promise,
    cancel: () => settle(false)
  }
}

export function settleAgentChatMessageFocus(
  target: AgentChatMessageFocusTarget,
  scrolledToMessage: boolean
): void {
  target.settle(scrolledToMessage)
}
