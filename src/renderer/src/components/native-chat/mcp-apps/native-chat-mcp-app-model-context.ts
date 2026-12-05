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

export type NativeChatMcpAppModelContextTaken = {
  /** The person's text, then the context blocks; the text alone when no view saved any. */
  text: string
  /** The send was refused: the contexts go back to their views, unless a view saved a newer one. */
  handBack: () => void
}

/**
 * Takes what the chat's views saved for the model, as the agent receives it with the person's
 * message: each context quoted under the view it came from. A message carries each one once.
 */
export function takeNativeChatMcpAppModelContext(
  sessionId: string | undefined,
  text: string
): NativeChatMcpAppModelContextTaken {
  const ofChat = sessionId === undefined ? undefined : pending.get(sessionId)
  if (sessionId === undefined || !ofChat || ofChat.size === 0) {
    return { text, handBack: () => undefined }
  }
  pending.delete(sessionId)
  notify()
  const blocks = [...ofChat.values()].map(
    ({ app, text: context }) =>
      `Context from the "${app.tool}" view of the MCP server "${app.server}":\n${quoted(context)}`
  )
  return {
    text: [text, ...blocks].filter((part) => part.length > 0).join('\n\n'),
    handBack: () => {
      const current = pending.get(sessionId) ?? new Map<string, PendingContext>()
      for (const [callId, context] of ofChat) {
        if (!current.has(callId)) {
          current.set(callId, context)
        }
      }
      pending.set(sessionId, current)
      notify()
    }
  }
}
