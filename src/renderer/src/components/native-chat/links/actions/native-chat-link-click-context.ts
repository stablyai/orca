import { createContext, useContext, useMemo, type RefObject } from 'react'
import type { LinkActionRequest } from '@/components/link-actions/link-action-request'
import type { NativeChatFileOpener } from './use-native-chat-file-link-click'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'

export type NativeChatLinkActionRequestHost = {
  request: (request: LinkActionRequest) => void
  rootRef: RefObject<HTMLElement | null>
}

/** The chat's one link handler, provided by its session view; undefined where the chat cannot open links. */
export const NativeChatLinkClickContext = createContext<
  CommentMarkdownLinkClickHandler | undefined
>(undefined)

/** Every chat surface that renders a link reads the handler here; outside a session view there is none. */
export function useNativeChatLinkClick(): CommentMarkdownLinkClickHandler | undefined {
  return useContext(NativeChatLinkClickContext)
}

/** The surface's shared LinkActionPopover host, for controls outside markdown links. */
export const NativeChatLinkActionRequestContext =
  createContext<NativeChatLinkActionRequestHost | null>(null)

export function useNativeChatLinkActionRequest(): NativeChatLinkActionRequestHost | null {
  return useContext(NativeChatLinkActionRequestContext)
}

export function useNativeChatLinkActionRequestHost(
  request: (request: LinkActionRequest) => void,
  rootRef: RefObject<HTMLElement | null>
): NativeChatLinkActionRequestHost {
  return useMemo(() => ({ request, rootRef }), [request, rootRef])
}

/** Explicit open buttons' file actions, which bypass link-click settings and the link popover. */
export const NativeChatFileOpenContext = createContext<NativeChatFileOpener | undefined>(undefined)

export function useNativeChatFileOpen(): NativeChatFileOpener | undefined {
  return useContext(NativeChatFileOpenContext)
}
