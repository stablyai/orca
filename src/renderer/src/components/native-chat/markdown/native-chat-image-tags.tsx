import { ImageIcon } from 'lucide-react'
import type { ElementType } from 'react'
import type { Element, ElementContent, Root } from 'hast'
import type { CommentMarkdownExtension } from '@/components/comment-markdown/CommentMarkdown'
import { sentImagePromptMarkers } from '#shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { NativeChatPromptPill } from '../composer/editor/NativeChatPromptPill'
import { nativeChatImageNumberLabel } from '../media/images/native-chat-image-label'

/** Only decorate prose after Markdown has separated links and code from the message. */
export function withImageTags(
  base: CommentMarkdownExtension,
  count: number
): CommentMarkdownExtension {
  function decorate(parent: Element): void {
    if (['a', 'pre', 'code'].includes(parent.tagName)) {
      return
    }
    let next: ElementContent[] | undefined
    for (const [index, child] of parent.children.entries()) {
      if (child.type === 'element') {
        decorate(child)
      }
      let offset = 0
      if (child.type === 'text' && child.value.includes('[Image #')) {
        for (const marker of sentImagePromptMarkers(child.value)) {
          if (marker.number < 1 || marker.number > count) {
            continue
          }
          next ??= parent.children.slice(0, index)
          if (marker.start > offset) {
            next.push({ type: 'text', value: child.value.slice(offset, marker.start) })
          }
          next.push({
            type: 'element',
            tagName: 'span',
            properties: { dataOrcaImageNumber: marker.number },
            children: []
          })
          offset = marker.end
        }
      }
      if (offset && child.type === 'text') {
        if (offset < child.value.length) {
          next?.push({ type: 'text', value: child.value.slice(offset) })
        }
      } else {
        next?.push(child)
      }
    }
    if (next) {
      parent.children = next
    }
  }
  function decorateRoot(tree: Root): void {
    for (const node of tree.children) {
      if (node.type === 'element') {
        decorate(node)
      }
    }
  }
  const Span: ElementType = base.components.span ?? 'span'
  return {
    ...base,
    rehypePlugins: [...(base.rehypePlugins ?? []), () => decorateRoot],
    components: {
      ...base.components,
      span: ({ node, ...props }) => {
        const number = node?.properties.dataOrcaImageNumber
        return typeof number === 'number' ? (
          <NativeChatPromptPill
            icon={ImageIcon}
            label={nativeChatImageNumberLabel(number)}
            draggable={false}
            selected={false}
          />
        ) : (
          <Span {...props} />
        )
      }
    }
  }
}
