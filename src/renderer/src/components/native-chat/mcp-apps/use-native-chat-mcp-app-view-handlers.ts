import { useMemo } from 'react'
import { structuredAgentSessionTabId } from '../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  McpAppHostError,
  type McpAppDisplayMode
} from '../../../../../shared/mcp-apps/mcp-app-protocol'
import type { NativeChatMcpApp } from '../../../../../shared/mcp-apps/mcp-app-tool-ui'
import type { AgentSessionMcpAppViewCallError } from '../../../../../shared/mcp-apps/mcp-app-view-record'
import { requestNativeChatComposerFocus } from '../composer/focus/native-chat-composer-focus-intent'
import type { NativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { keepNativeChatMcpAppModelContext } from './native-chat-mcp-app-model-context'
import type { NativeChatMcpAppViewCardHandlers } from './native-chat-mcp-app-view-host'
import {
  callNativeChatMcpAppViewTool,
  readNativeChatMcpAppViewResource,
  type NativeChatMcpAppViewIdentity
} from './native-chat-mcp-app-view-read-client'
import { nativeChatMcpAppViewCallFailureText } from './native-chat-mcp-app-view-text'

/**
 * What a card answers for its view: tool calls and resource reads go to the chat's host, a message
 * goes to the chat's composer unsent, and context for the model waits for the next message.
 */
export function useNativeChatMcpAppViewHandlers({
  owner,
  callId,
  app,
  onCallOutcome,
  onDisplayMode
}: {
  owner: NativeChatVisualOwner
  callId: string
  app: NativeChatMcpApp
  /** How the view's latest tool call went: null when it ran. */
  onCallOutcome: (failure: AgentSessionMcpAppViewCallError | null) => void
  onDisplayMode: (mode: McpAppDisplayMode) => void
}): NativeChatMcpAppViewCardHandlers {
  const { sessionId, tabId } = owner
  const environmentId = owner.target.kind === 'environment' ? owner.target.environmentId : null
  const { server, tool, resourceUri } = app
  return useMemo<NativeChatMcpAppViewCardHandlers>(() => {
    const identity: NativeChatMcpAppViewIdentity = {
      target: environmentId === null ? { kind: 'local' } : { kind: 'environment', environmentId },
      sessionId,
      callId
    }
    return {
      callTool: async (name, args) => {
        const reply = await callNativeChatMcpAppViewTool(identity, name, args)
        if (reply.ok) {
          onCallOutcome(null)
          return reply.result
        }
        onCallOutcome(reply.error)
        throw new McpAppHostError(reply.message || nativeChatMcpAppViewCallFailureText(reply.error))
      },
      readResource: async (uri) => {
        const reply = await readNativeChatMcpAppViewResource(identity, uri)
        if (reply.ok) {
          return { contents: reply.contents }
        }
        throw new McpAppHostError(reply.message || nativeChatMcpAppViewCallFailureText(reply.error))
      },
      message: (text) => {
        // Unsent: the person reads what a view wrote before it goes to the agent.
        requestNativeChatComposerFocus(tabId ?? structuredAgentSessionTabId(sessionId), {
          append: text
        })
        return true
      },
      updateModelContext: (context) => {
        keepNativeChatMcpAppModelContext(sessionId, callId, { server, tool, resourceUri }, context)
        return true
      },
      requestDisplayMode: (mode) => {
        onDisplayMode(mode)
        return mode
      }
    }
  }, [
    callId,
    environmentId,
    onCallOutcome,
    onDisplayMode,
    resourceUri,
    server,
    sessionId,
    tabId,
    tool
  ])
}
