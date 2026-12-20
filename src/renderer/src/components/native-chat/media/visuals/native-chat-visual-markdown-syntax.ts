// Parse assistant visual directives as markdown blocks so fences, quotes and lists retain their grammar.

import type { Node, Paragraph, Root, RootContent } from 'mdast'
import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import type { Processor, PluggableList } from 'unified'
import {
  NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE,
  parseNativeChatDirectiveLine
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { visualMicromarkExtension } from '../../../../../../shared/native-chat/visuals/native-chat-visual-micromark'

const TOKEN_TYPE = 'nativeChatVisual'

// Hast properties the placeholder carries through sanitize to the React component.
const NONCE_PROPERTY = 'dataOrcaVisual'
const FILE_PROPERTY = 'dataOrcaVisualFile'
const TITLE_PROPERTY = 'dataOrcaVisualTitle'
const HOOK_PROPERTY = 'dataOrcaVisualHook'
export const NATIVE_CHAT_VISUAL_PLACEHOLDER_PROPERTIES = [
  NONCE_PROPERTY,
  FILE_PROPERTY,
  TITLE_PROPERTY,
  HOOK_PROPERTY
] as const

export type NativeChatVisualNode = Node & {
  type: 'nativeChatVisual'
  file: string
  title: string | null
  /** Set for a webhook card line, whose file and title stay empty. */
  hookId: string | null
  /** The line as written, for a directive shown as text instead. */
  source: string
  data?: { hName?: string; hProperties?: Record<string, string> }
}

declare module 'mdast' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface.
  interface RootContentMap {
    nativeChatVisual: NativeChatVisualNode
  }
}

const visualFromMarkdown: FromMarkdownExtension = {
  enter: {
    [TOKEN_TYPE](token) {
      this.enter(
        { type: 'nativeChatVisual', file: '', title: null, hookId: null, source: '' },
        token
      )
    }
  },
  exit: {
    [TOKEN_TYPE](token) {
      const node = this.stack.at(-1)
      const source = this.sliceSerialize(token)
      const directive = parseNativeChatDirectiveLine(source)
      if (node?.type === 'nativeChatVisual' && directive) {
        if (directive.kind === 'visual') {
          node.file = directive.value.file
          node.title = directive.value.title
        } else {
          node.hookId = directive.value.hookId
        }
        node.source = source
      }
      this.exit(token)
    }
  }
}

function literalParagraph(node: NativeChatVisualNode): Paragraph {
  return { type: 'paragraph', children: [{ type: 'text', value: node.source }] }
}

type ChildList = { children: RootContent[] }

function hasChildren(node: RootContent): node is RootContent & ChildList {
  return 'children' in node && Array.isArray(node.children)
}

/** Mount only standalone top-level directives within the per-message cap; render nested/excess directives as authored text. */
function placeVisuals(
  parent: ChildList,
  isRoot: boolean,
  nonce: string,
  mounted: { count: number }
): void {
  parent.children = parent.children.map((child) => {
    if (child.type === 'nativeChatVisual') {
      if (!isRoot || mounted.count >= NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE) {
        return literalParagraph(child)
      }
      mounted.count += 1
      child.data = {
        hName: 'div',
        hProperties: {
          [NONCE_PROPERTY]: nonce,
          ...(child.hookId
            ? { [HOOK_PROPERTY]: child.hookId }
            : {
                [FILE_PROPERTY]: child.file,
                ...(child.title ? { [TITLE_PROPERTY]: child.title } : {})
              })
        }
      }
      return child
    }
    if (hasChildren(child)) {
      placeVisuals(child, false, nonce, mounted)
    }
    return child
  })
}

/** Use an unguessable per-message nonce so reply HTML cannot forge mountable placeholders. */
export function remarkNativeChatVisuals(this: Processor, nonce: string): (tree: Root) => void {
  const data = this.data()
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), visualMicromarkExtension]
  data.fromMarkdownExtensions = [...(data.fromMarkdownExtensions ?? []), visualFromMarkdown]
  return (tree) => placeVisuals(tree, true, nonce, { count: 0 })
}

export function nativeChatVisualRemarkPlugins(nonce: string): PluggableList {
  return [[remarkNativeChatVisuals, nonce]]
}
