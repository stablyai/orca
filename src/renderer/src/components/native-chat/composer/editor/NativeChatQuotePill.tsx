import { Node, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { Quote, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { focusMountedNativeChatEditor } from './native-chat-mounted-editor-view'
import { QUOTE_NODE } from './native-chat-prompt-document-text'

function NativeChatQuotePill({ editor, getPos, node, selected }: NodeViewProps): React.JSX.Element {
  const t = useTranslate()
  const quote = String(node.attrs.token).replace(/^> ?/gm, '')
  const summary = quote.slice(0, 160).replace(/\s+/g, ' ').trim()
  const previewLabel = t(
    'components.native-chat.composer.previewQuote',
    'Preview quote: {{summary}}',
    {
      summary
    }
  )

  const remove = (): void => {
    const pos = getPos()
    if (pos === undefined || !editor.isEditable || editor.view.composing) {
      return
    }
    const { doc, tr } = editor.state
    const $pos = doc.resolve(pos)
    if ($pos.parent.childCount !== 1) {
      tr.delete(pos, pos + node.nodeSize)
    } else {
      const end = $pos.after()
      const next = doc.resolve(end).nodeAfter
      tr.delete($pos.before(), end + (next?.content.size === 0 ? next.nodeSize : 0))
    }
    editor.view.dispatch(closeHistory(tr))
    editor.view.dispatch(closeHistory(editor.state.tr))
    focusMountedNativeChatEditor(editor)
  }

  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false} data-native-chat-quote="">
      <Popover>
        <Badge variant="promptPill" data-selected={selected}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost-inset"
              size="xs"
              aria-label={previewLabel}
              className="min-w-0 shrink justify-start"
            >
              <Quote className="size-3" aria-hidden="true" />
              <span className="truncate" dir="auto">
                {summary}
              </span>
            </Button>
          </PopoverTrigger>
          <Button
            type="button"
            variant="ghost-inset"
            size="icon-xs-round"
            aria-label={t('components.native-chat.composer.removeQuote', 'Remove quote')}
            onClick={remove}
          >
            <X className="size-3" aria-hidden="true" />
          </Button>
        </Badge>
        <PopoverContent
          side="top"
          align="start"
          aria-label={t('components.native-chat.composer.quotedText', 'Quoted text')}
          wheelScroll
          className="w-80 max-w-(--radix-popover-content-available-width)"
          dir="auto"
        >
          <div className="scrollbar-sleek max-h-60 overflow-auto p-3 text-sm wrap-anywhere whitespace-pre-wrap select-text">
            {quote}
          </div>
        </PopoverContent>
      </Popover>
    </NodeViewWrapper>
  )
}

export const NativeChatQuote = Node.create({
  name: QUOTE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ token: { default: '' } }),
  addNodeView: () => ReactNodeViewRenderer(NativeChatQuotePill),
  renderText: ({ node }) => String(node.attrs.token),
  renderHTML: ({ node }) => ['span', {}, String(node.attrs.token)]
})
