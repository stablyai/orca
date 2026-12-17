import { useMemo, useRef, useState } from 'react'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { useNativeChatLinkActions } from '../../native-chat/links/actions/use-native-chat-link-actions'
import { useTranslate } from '@/i18n/use-translate'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { withoutNativeChatVisualDirectiveLines } from '../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { MarkdownPreview, MonacoEditor } from '../editor-lazy-views'
import { MarkdownTableOfContentsToggle } from '../markdown/navigation/MarkdownTableOfContentsToggle'
import { MarkdownPreviewSizeGate } from '../markdown-preview/render-tree/MarkdownPreviewSizeGate'
import EditorViewToggle, { type EditorToggleValue } from '../view-mode/EditorViewToggle'

const REPLY_VIEW_MODES = ['source', 'preview'] as const
const ignoreEdit = (): void => {}

export function AgentReplyTab({
  file,
  viewStateId,
  isVisible
}: {
  file: OpenFile
  viewStateId: string
  isVisible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [mode, setMode] = useState<EditorToggleValue>('preview')
  const [showTableOfContents, setShowTableOfContents] = useState(false)
  const markdown = file.agentReplyMarkdown
  const preview = useMemo(() => withoutNativeChatVisualDirectiveLines(markdown ?? ''), [markdown])
  const rootRef = useRef<HTMLDivElement>(null)
  const { onLinkClick, linkActionRequest, closeLinkActions } = useNativeChatLinkActions(
    file.agentReplyLinkContext ?? null,
    rootRef,
    {
      sessionId: file.id,
      isVisible: isVisible && mode === 'preview',
      opensInSystemBrowserOnMiddleClick: true
    }
  )
  if (markdown === undefined) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t(
          'components.native-chat.agentReplyTab.unavailable',
          'This reply is unavailable in this window.'
        )}
      </div>
    )
  }
  return (
    <>
      <div className="flex shrink-0 justify-end gap-1 border-b border-border px-3 py-1">
        <EditorViewToggle value={mode} modes={REPLY_VIEW_MODES} onChange={setMode} />
        <MarkdownTableOfContentsToggle
          open={showTableOfContents}
          disabled={mode === 'source'}
          onToggle={() => setShowTableOfContents((open) => !open)}
        />
      </div>
      <div ref={rootRef} tabIndex={-1} className="min-h-0 flex-1">
        {mode === 'preview' ? (
          <MarkdownPreviewSizeGate content={preview}>
            <MarkdownPreview
              content={preview}
              filePath={file.filePath}
              scrollCacheKey={`${viewStateId}:preview`}
              linkClickOverride={onLinkClick ?? null}
              showTableOfContents={showTableOfContents}
              onCloseTableOfContents={() => setShowTableOfContents(false)}
              nativeChatFileLinks
              disableImages
            />
          </MarkdownPreviewSizeGate>
        ) : (
          <MonacoEditor
            fileId={file.id}
            filePath={file.filePath}
            viewStateKey={viewStateId}
            relativePath={file.relativePath}
            content={markdown}
            language="markdown"
            readOnly
            onContentChange={ignoreEdit}
            onSave={ignoreEdit}
          />
        )}
      </div>
      <LinkActionPopover request={linkActionRequest} onClose={closeLinkActions} />
    </>
  )
}
