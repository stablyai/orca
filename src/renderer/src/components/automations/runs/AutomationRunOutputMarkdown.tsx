import React, { useCallback, useMemo, useRef, type CSSProperties } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { resolveNativeChatFontSizes } from '../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { withWindowNativeChatFontSize } from '../../native-chat/appearance/native-chat-appearance-style'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import type { CommentMarkdownLinkClickHandler } from '@/components/comment-markdown/comment-markdown-element-renderers'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { isTerminalLinkActionActivation } from '@/components/terminal-pane/links/gestures/terminal-link-activation'
import { useAppStore } from '@/store/index'
import { openMarkdownFileLinkWithSystemDefault } from '@/components/editor/markdown/link-routing/markdown-file-link-system-open'
import { nativeChatPlainLinkClickBehavior } from '../../native-chat/links/actions/native-chat-link-click-behavior'
import { useNativeChatLinkActions } from '../../native-chat/links/actions/use-native-chat-link-actions'
import {
  canOpenLocalFileWithoutWorkspace,
  isFileUriHref,
  resolveAutomationRunFileLinkContext,
  type AutomationRunLinkTarget
} from './automation-run-link-context'

export function AutomationRunOutputMarkdown({
  runId,
  content,
  linkTarget
}: {
  runId: string
  content: string
  linkTarget: AutomationRunLinkTarget | null
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const { nativeChatAppearance, windowNativeChatFontSize, terminalFontSize } = useAppStoreFields(
    ['settings', 'nativeChatFontSize'],
    useShallow((state) => ({
      nativeChatAppearance: state.settings?.nativeChatAppearance,
      windowNativeChatFontSize: state.nativeChatFontSize,
      terminalFontSize: state.settings?.nativeChatAppearance?.matchTerminalInterface
        ? state.settings.terminalFontSize
        : undefined
    }))
  )
  const style = useMemo<CSSProperties & Record<`--${string}`, string>>(() => {
    const { fontSize, codeFontSize } = resolveNativeChatFontSizes({
      nativeChatAppearance: withWindowNativeChatFontSize(
        nativeChatAppearance,
        windowNativeChatFontSize
      ),
      terminalFontSize
    })
    return {
      '--text-sm': `${fontSize}px`,
      '--text-chat-code': `${codeFontSize}px`,
      '--chat-inline-code-ratio': `${codeFontSize / fontSize}em`
    }
  }, [nativeChatAppearance, windowNativeChatFontSize, terminalFontSize])
  const fileLinkContext = useMemo(
    () => resolveAutomationRunFileLinkContext(linkTarget),
    [linkTarget]
  )
  const allowWorkspaceLessLocalFile = canOpenLocalFileWithoutWorkspace(linkTarget)
  const {
    onLinkClick: workspaceOnLinkClick,
    linkActionRequest,
    closeLinkActions
  } = useNativeChatLinkActions(fileLinkContext, rootRef, {
    sessionId: runId,
    isVisible: true
  })

  const onLinkClick = useCallback<CommentMarkdownLinkClickHandler>(
    (event, href) => {
      // Runs record no launch directory, so only absolute file: URLs are handled.
      if (!isFileUriHref(href)) {
        return
      }
      if (workspaceOnLinkClick) {
        workspaceOnLinkClick(event, href)
        return
      }
      if (!allowWorkspaceLessLocalFile) {
        return
      }
      if (
        isTerminalLinkActionActivation(event) &&
        nativeChatPlainLinkClickBehavior(useAppStore.getState().settings) === 'none'
      ) {
        return
      }
      void openMarkdownFileLinkWithSystemDefault(href, null)
    },
    [allowWorkspaceLessLocalFile, workspaceOnLinkClick]
  )

  return (
    <div ref={rootRef}>
      <CommentMarkdown
        variant="document"
        content={content}
        allowFileUriLinks={fileLinkContext !== null || allowWorkspaceLessLocalFile}
        onLinkClick={onLinkClick}
        expandImages
        singleTildeStrikethrough={false}
        style={style}
        className="text-sm leading-relaxed text-foreground [&_h1]:text-[1.2857em] [&_h2]:text-[1.1429em] [&_h3]:text-[1.0714em] [&_table]:text-[0.9286em] [&_:not(pre)>code]:text-[length:var(--chat-inline-code-ratio)] [&_pre]:text-[length:var(--text-chat-code)] [&_pre_code]:text-[length:inherit]"
      />
      <LinkActionPopover request={linkActionRequest} onClose={closeLinkActions} />
    </div>
  )
}
