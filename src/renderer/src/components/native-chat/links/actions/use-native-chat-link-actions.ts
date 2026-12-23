import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { useCallback, useState, type RefObject } from 'react'
import {
  closeLinkActionRequest,
  type LinkActionRequest
} from '@/components/link-actions/link-action-request'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { routeNativeChatHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import { useAppStore } from '../../../../store/index'
import type { AppState } from '@/store/types'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { resolveNativeChatHttpLinkRouting } from './native-chat-link-target-actions'
import { resolveAppHttpLinkHost } from '@/lib/browser/navigation/app-http-link-open'
import { handleNativeChatWebLink } from './native-chat-web-link-actions'
import { chatWebClickBehavior } from './native-chat-link-click-behavior'
import {
  useNativeChatExplicitFileOpener,
  useNativeChatFileLinkClick,
  type NativeChatFileOpener
} from './use-native-chat-file-link-click'

export type NativeChatLinkActions = {
  onLinkClick: CommentMarkdownLinkClickHandler | undefined
  /** Explicit open buttons' file actions, which bypass link-click settings. */
  openFile: NativeChatFileOpener | undefined
  linkActionRequest: LinkActionRequest | null
  /** Shows the popover for a click this hook's own context did not handle. */
  requestLinkActions: (request: LinkActionRequest) => void
  closeLinkActions: (dismissed?: LinkActionRequest) => void
}

export type NativeChatWebLinkSource = Pick<
  NativeChatFileLinkContext,
  'worktreeId' | 'sourceTabId' | 'openWebInOwnerWindow'
>

/** Where a web link opens from, when it should not open from the transcript's own context. */
export type NativeChatWebLinkSourceResolver = (state: AppState) => NativeChatWebLinkSource | null

/** Match terminal destination popovers: files open in Orca/default app, HTTP(S) links in a browser. */
export function useNativeChatLinkActions(
  context: NativeChatFileLinkContext | null,
  rootRef: RefObject<HTMLElement | null>,
  scope: {
    sessionId: string | null
    isVisible: boolean
    resolveWebLinkSource?: NativeChatWebLinkSourceResolver
  }
): NativeChatLinkActions {
  const [linkActionRequest, setLinkActionRequest] = useState<LinkActionRequest | null>(null)
  const openFile = useNativeChatExplicitFileOpener(context)
  const scopeKey = JSON.stringify([
    context?.worktreeId,
    context?.runtimeEnvironmentId,
    scope.sessionId
  ])
  const [previousScopeKey, setPreviousScopeKey] = useState(scopeKey)
  if (previousScopeKey !== scopeKey || (!scope.isVisible && linkActionRequest !== null)) {
    setPreviousScopeKey(scopeKey)
    setLinkActionRequest(null)
  }
  const closeLinkActions = useCallback((dismissed?: LinkActionRequest) => {
    setLinkActionRequest((current) => closeLinkActionRequest(current, dismissed))
  }, [])

  const onLinkClick = useNativeChatLinkClick(
    context,
    setLinkActionRequest,
    rootRef,
    scope.resolveWebLinkSource
  )
  return {
    onLinkClick,
    openFile,
    linkActionRequest,
    requestLinkActions: setLinkActionRequest,
    closeLinkActions
  }
}

/** One transcript's link clicks; `request` shows the shared destination popover. A group room
 *  has one popover and a link context per member, so it calls this once per member. */
export function useNativeChatLinkClick(
  context: NativeChatFileLinkContext | null,
  request: (request: LinkActionRequest) => void,
  rootRef: RefObject<HTMLElement | null>,
  resolveWebLinkSource?: NativeChatWebLinkSourceResolver
): CommentMarkdownLinkClickHandler | undefined {
  const openFileLink = useNativeChatFileLinkClick(context, request, rootRef)
  const canRouteWithoutContext = useAppStoreKeyWhen(
    !context && !!resolveWebLinkSource,
    'settings',
    (settings) => settings?.openLinksInApp === true,
    false
  )
  const onLinkClick = useCallback<CommentMarkdownLinkClickHandler>(
    (event, href) => {
      const route = routeNativeChatHref(href)
      if (route.kind === 'file') {
        openFileLink?.(event, href)
        return
      }
      if (route.kind !== 'web' || !/^https?:/i.test(route.url)) {
        return
      }
      // Read at click time: settings and workspace ownership must not re-render the transcript.
      const state = useAppStore.getState()
      const source: NativeChatWebLinkSource | null =
        resolveWebLinkSource?.(state) ??
        context ??
        (state.settings?.openLinksInApp ? resolveAppHttpLinkHost() : null)
      if (!source) {
        return
      }
      const plainClickBehavior = chatWebClickBehavior(state.settings)
      const anchor = event.currentTarget
      handleNativeChatWebLink(event, route.url, {
        worktreeId: source.worktreeId,
        sourceTabId: source.sourceTabId,
        openWebInOwnerWindow: source.openWebInOwnerWindow,
        ...resolveNativeChatHttpLinkRouting(state, source.worktreeId, route.url),
        inApp: state.settings?.openLinksInApp,
        actionsEnabled: plainClickBehavior === 'actions',
        plainClickBehavior,
        restoreFocus: () =>
          (anchor.isConnected ? anchor : rootRef.current)?.focus({ preventScroll: true }),
        request
      })
    },
    [context, openFileLink, request, rootRef, resolveWebLinkSource]
  )

  return context || canRouteWithoutContext ? onLinkClick : undefined
}
