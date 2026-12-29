import { useContext, useLayoutEffect } from 'react'
import {
  Node,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type Editor,
  type NodeViewProps
} from '@tiptap/react'
import { closeHistory } from '@tiptap/pm/history'
import { ListChecks, X } from 'lucide-react'
import { registerBotItemDestination } from '@/components/bots/items/list/bot-item-drag'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatPromptPill } from '../composer/editor/NativeChatPromptPill'
import {
  focusMountedNativeChatEditor,
  mountedEditorView
} from '../composer/editor/native-chat-mounted-editor-view'
import { positionPromptFileDrop } from '../composer/editor/native-chat-prompt-pill-drag'
import {
  deletePromptPill,
  insertPromptPills
} from '../composer/editor/native-chat-prompt-pill-move'
import { BotItemChatContext, ITEM_NODE, itemReference } from './bot-item-reference'

function BotItemPill({ editor, node, selected, getPos }: NodeViewProps): React.JSX.Element {
  const t = useTranslate()
  const label = `#${node.attrs.number} ${node.attrs.title}`
  const remove = () => {
    const pos = getPos()
    if (pos !== undefined && editor.isEditable) {
      const tr = closeHistory(editor.state.tr)
      deletePromptPill(tr, pos)
      editor.view.dispatch(tr.setTime(0))
      focusMountedNativeChatEditor(editor)
    }
  }
  return (
    <NodeViewWrapper as="span" className="inline" contentEditable={false}>
      <NativeChatPromptPill
        icon={ListChecks}
        label={label}
        title={label}
        selected={selected}
        data-native-chat-bot-item={node.attrs.number}
        trailing={
          <Button
            type="button"
            variant="ghost-inset"
            size="icon-xs"
            className="-mr-1 size-4"
            aria-label={t('bots.items.removeReference', 'Remove reference to {{item}}', {
              item: label
            })}
            onMouseDown={(e) => e.preventDefault()}
            onClick={remove}
          >
            <X />
          </Button>
        }
      />
    </NodeViewWrapper>
  )
}

export const NativeChatBotItemReference = Node.create({
  name: ITEM_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addNodeView: () => ReactNodeViewRenderer(BotItemPill),
  addAttributes: () => ({
    owner: { default: '' },
    uid: { default: '' },
    number: { default: 0 },
    title: { default: '' },
    token: { default: '' },
    after: { default: '' }
  }),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => ['span', {}, node.attrs.token]
})

export function useBotItemDrop(
  editor: Editor | null,
  scopeKey: string | undefined,
  composing: () => boolean
) {
  const bot = useContext(BotItemChatContext)
  useLayoutEffect(() => {
    if (!bot || bot.shareViewer || !editor) {
      return
    }
    const view = mountedEditorView(editor)
    if (!view) {
      return
    }
    return registerBotItemDestination({
      bot,
      accepts: (target) =>
        view.editable &&
        !view.composing &&
        !composing() &&
        (target === undefined || (target instanceof HTMLElement && view.dom.contains(target))),
      position: (event, marker) => positionPromptFileDrop(view, event, marker),
      insert(item) {
        const { doc, tr, schema, selection } = view.state
        let duplicate = false
        doc.descendants((node) => {
          if (node.type.name === ITEM_NODE && node.attrs.uid === item.uid) {
            duplicate = true
          }
          return !duplicate
        })
        if (!duplicate) {
          insertPromptPills(
            tr,
            selection.from,
            [schema.node(ITEM_NODE, itemReference(bot, item))],
            true
          )
          view.dispatch(closeHistory(tr).setTime(0).scrollIntoView())
        }
        focusMountedNativeChatEditor(editor)
      }
    })
  }, [bot, editor, scopeKey, composing])
}
