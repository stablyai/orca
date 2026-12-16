import { useContext, useMemo } from 'react'
import type { McpAppDisplayMode } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-host-extras'
import { MarkdownLinkHandlerContext } from '../../../components/markdown/links/markdown-link-handler'
import { setMobileNativeChatDraftText } from '../composer/drafts/mobile-native-chat-draft-store'
import type { mobileMcpAppOutcome } from './mobile-native-chat-mcp-app-outcome'
import type { McpAppHostHandlers } from './mobile-native-chat-mcp-app-view-exchange'
import {
  callMobileNativeChatMcpAppViewTool,
  readMobileNativeChatMcpAppViewResource
} from './mobile-native-chat-mcp-app-view-read'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'
import { mobileNativeChatMcpAppViewCallFailureText } from './mobile-native-chat-mcp-app-view-text'

/** What a card answers for its view on a phone. */
export function useMcpAppCardHandlers(
  source: MobileNativeChatMcpAppViewSource,
  callId: string,
  viewId: string | undefined,
  onCallOutcome: (failure: string | null) => void,
  uncertain: ReturnType<typeof mobileMcpAppOutcome>,
  onDisplayMode: (mode: McpAppDisplayMode) => McpAppDisplayMode
): McpAppHostHandlers {
  const openLink = useContext(MarkdownLinkHandlerContext)
  return useMemo<McpAppHostHandlers>(
    () => ({
      callTool: async (name, args, signal) => {
        const start = await uncertain.begin().catch(() => 'unavailable')
        if (start !== 'started') {
          const code = start === 'unknown' || start === 'busy' ? start : 'storage'
          onCallOutcome(code === 'unknown' ? null : code)
          throw new Error(mobileNativeChatMcpAppViewCallFailureText(code))
        }
        if (signal?.aborted) {
          await uncertain.finish(false)
          throw signal.reason
        }
        const reply = await callMobileNativeChatMcpAppViewTool(source, callId, viewId, name, args)
        await uncertain.finish(
          !reply.ok && reply.code === 'unknown',
          reply.ok ? undefined : reply.receipt
        )
        onCallOutcome(reply.ok || uncertain.snapshot() ? null : reply.code)
        if (reply.ok) {
          return reply.result
        }
        throw new Error(reply.message || mobileNativeChatMcpAppViewCallFailureText(reply.code))
      },
      readResource: async (uri) => {
        const reply = await readMobileNativeChatMcpAppViewResource(source, callId, viewId, uri)
        if (reply.ok) {
          return { contents: reply.contents }
        }
        throw new Error(reply.message || mobileNativeChatMcpAppViewCallFailureText(reply.code))
      },
      message: (text) => {
        const { draftKey } = source
        if (!draftKey) {
          return false
        }
        // Unsent: the person reads what a view wrote before it goes to the agent.
        setMobileNativeChatDraftText(draftKey, (draft) =>
          draft.trim() ? `${draft.trimEnd()}\n${text}` : text
        )
        return true
      },
      openLink: (url) => {
        openLink(url)
        return true
      },
      requestDisplayMode: onDisplayMode
    }),
    [callId, viewId, uncertain, onCallOutcome, onDisplayMode, openLink, source]
  )
}
