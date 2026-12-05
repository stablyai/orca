// What a view asked to tell the model (`ui/update-model-context`) waits here until the person's
// next message of that chat carries it. A view's latest context replaces its earlier one.

import { useSyncExternalStore } from 'react'
import type { NativeChatMcpApp } from '../../../../../shared/mcp-apps/mcp-app-tool-ui'
import type { McpAppModelContext } from '../../../../../shared/mcp-apps/mcp-app-view-requests'

type PendingContext = { app: NativeChatMcpApp; text: string }

/** Chat session id → tool call id → the context that view last saved. */
const pending = new Map<string, Map<string, PendingContext>>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function contextText(context: McpAppModelContext): string {
  const structured = context.structuredContent
    ? JSON.stringify(context.structuredContent, null, 2)
    : ''
  return [context.text.trim(), structured].filter((part) => part.length > 0).join('\n')
}

/** Keeps a view's context for the chat's next message; an empty one drops what was kept. */
export function keepNativeChatMcpAppModelContext(
  sessionId: string,
  callId: string,
  app: NativeChatMcpApp,
  context: McpAppModelContext
): void {
  const text = contextText(context)
  if (text.length === 0) {
    dropNativeChatMcpAppModelContext(sessionId, callId)
    return
  }
  const ofChat = pending.get(sessionId) ?? new Map<string, PendingContext>()
  ofChat.set(callId, { app, text })
  pending.set(sessionId, ofChat)
  notify()
}

export function dropNativeChatMcpAppModelContext(sessionId: string, callId: string): void {
  const ofChat = pending.get(sessionId)
  if (ofChat?.delete(callId)) {
    if (ofChat.size === 0) {
      pending.delete(sessionId)
    }
    notify()
  }
}

/** The context this view has waiting for the chat's next message, or null. */
export function useNativeChatMcpAppModelContextPending(
  sessionId: string,
  callId: string
): string | null {
  return useSyncExternalStore(subscribe, () => pending.get(sessionId)?.get(callId)?.text ?? null)
}

// Each line quoted, so the context reads as material from the view and never as the person's words.
function quoted(text: string): string {
  return text
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

type Carry = { sessionId: string; contexts: Map<string, PendingContext> }

// The contexts the send in progress took, until its sender asks how to settle them.
let carried: Carry | null = null

/**
 * The message as the agent receives it: the person's text, then what the chat's views saved for the
 * model. The contexts are taken: a message carries each one once.
 */
export function withNativeChatMcpAppModelContext(sessionId: string, text: string): string {
  const ofChat = pending.get(sessionId)
  if (!ofChat || ofChat.size === 0) {
    return text
  }
  pending.delete(sessionId)
  notify()
  const carry: Carry = { sessionId, contexts: ofChat }
  carried = carry
  // Only the sender that is on the stack right now may settle this carry.
  queueMicrotask(() => {
    if (carried === carry) {
      carried = null
    }
  })
  const blocks = [...ofChat.values()].map(
    ({ app, text: context }) =>
      `Context from the "${app.tool}" view of the MCP server "${app.server}":\n${quoted(context)}`
  )
  return [text, ...blocks].filter((part) => part.length > 0).join('\n\n')
}

/**
 * For the sender, right after the send that may have carried contexts returns: how to settle them
 * once the send is admitted or refused. A refused send hands its contexts back to their views,
 * unless a view saved a newer one meanwhile. Null when the send carried none.
 */
export function settleNativeChatMcpAppModelContextCarry(): ((accepted: boolean) => void) | null {
  const carry = carried
  carried = null
  if (!carry) {
    return null
  }
  return (accepted) => {
    if (accepted) {
      return
    }
    const ofChat = pending.get(carry.sessionId) ?? new Map<string, PendingContext>()
    for (const [callId, context] of carry.contexts) {
      if (!ofChat.has(callId)) {
        ofChat.set(callId, context)
      }
    }
    pending.set(carry.sessionId, ofChat)
    notify()
  }
}
