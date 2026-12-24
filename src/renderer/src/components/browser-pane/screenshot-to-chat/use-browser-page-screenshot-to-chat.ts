import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { nativeChatComposerScopeDestination } from '@/components/native-chat/composer/focus/native-chat-composer-destination'
import type { NativeChatComposerHandle } from '@/components/native-chat/composer/native-chat-composer-types'
import { insertNativeChatComposerDraftText } from '@/components/native-chat/drafts/native-chat-composer-draft-insertion'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { isStructuredTab } from '../../../../../shared/agent-session/view/structured-agent-session-tab'
import { captureMarkupBaseImage, type MarkupBaseImage } from '../annotate/capture/markup-base-image'
import {
  browserScreenshotFileName,
  browserScreenshotPageContext,
  formatBrowserScreenshotMarkdown,
  screenshotDataUrlToPngBytes,
  type BrowserScreenshotPageContext
} from './browser-screenshot-to-chat'

export type BrowserScreenshotToChatAction = {
  captureScreenshotToChat: () => Promise<void>
  capturing: boolean
}

/** The draft scope of the chat tab currently active in `worktreeId`, or null when it isn't a chat. */
export function activeWorktreeChatDraftScope(worktreeId: string): string | null {
  const state = useAppStore.getState()
  const tabs = state.unifiedTabsByWorktree[worktreeId] ?? []
  const activeGroupId = state.activeGroupIdByWorktree[worktreeId]
  const group = activeGroupId
    ? (state.groupsByWorktree[worktreeId] ?? []).find((entry) => entry.id === activeGroupId)
    : undefined
  const activeTabId =
    group?.activeTabId ?? state.activeTabIdByWorktree?.[worktreeId] ?? state.activeTabId ?? null
  const tab = tabs.find((entry) => entry.id === activeTabId)
  if (!tab || !isStructuredTab(tab)) {
    return null
  }
  return structuredAgentSessionDraftScopeKey(tab.entityId)
}

/** The primary chat composer mounted for `worktreeId`'s active chat tab, if any. */
export function activeWorktreeChatComposerHandle(worktreeId: string): {
  scopeKey: string
  handle: NativeChatComposerHandle
} | null {
  const scopeKey = activeWorktreeChatDraftScope(worktreeId)
  const handle = scopeKey ? nativeChatComposerScopeDestination(scopeKey) : null
  return scopeKey && handle ? { scopeKey, handle } : null
}

/** Capture the browser pane's viewport and attach it to the workspace's main chat composer. */
export function useBrowserScreenshotToChat(
  webviewRef: { current: Electron.WebviewTag | null },
  worktreeId: string,
  page: { url: string; title?: string | null }
): BrowserScreenshotToChatAction {
  const [capturing, setCapturing] = useState(false)
  const capturingRef = useRef(false)
  const webviewRefRef = useRef(webviewRef)
  webviewRefRef.current = webviewRef
  const pageContextRef = useRef<BrowserScreenshotPageContext>(browserScreenshotPageContext(page))
  pageContextRef.current = browserScreenshotPageContext(page)
  const worktreeIdRef = useRef(worktreeId)
  worktreeIdRef.current = worktreeId

  const captureScreenshotToChat = useCallback(async (): Promise<void> => {
    if (capturingRef.current) {
      return
    }
    capturingRef.current = true
    setCapturing(true)
    try {
      const webview = webviewRefRef.current.current
      const destination = activeWorktreeChatComposerHandle(worktreeIdRef.current)
      const fail = (key: string, fallback: string): void => {
        toast.error(translate(key, fallback))
      }
      if (!webview) {
        fail('components.browser.screenshotToChat.noPage', 'There is no page to screenshot.')
        return
      }
      if (!destination?.handle.attachGeneratedImage) {
        fail(
          'components.browser.screenshotToChat.noComposer',
          'Open a chat in this workspace to attach the screenshot.'
        )
        return
      }
      let image: MarkupBaseImage
      try {
        image = await captureMarkupBaseImage({ kind: 'webview', webview })
      } catch {
        fail('components.browser.screenshotToChat.captureFailed', 'Could not capture the page.')
        return
      }
      const png = screenshotDataUrlToPngBytes(image.dataUrl)
      if (!png) {
        fail('components.browser.screenshotToChat.captureFailed', 'Could not capture the page.')
        return
      }
      const context = pageContextRef.current
      const id = await destination.handle.attachGeneratedImage(
        new Blob([png], { type: 'image/png' }),
        { png, fileName: browserScreenshotFileName(context) }
      )
      if (!id) {
        fail(
          'components.browser.screenshotToChat.attachFailed',
          'Could not attach the screenshot to the chat.'
        )
        return
      }
      const text = formatBrowserScreenshotMarkdown(context)
      if (text) {
        insertNativeChatComposerDraftText(destination.scopeKey, `\n\n${text}`)
      }
      destination.handle.focus?.({ glow: true })
      toast.success(
        translate('components.browser.screenshotToChat.attached', 'Screenshot added to chat')
      )
    } finally {
      capturingRef.current = false
      setCapturing(false)
    }
  }, [])

  return { captureScreenshotToChat, capturing }
}
