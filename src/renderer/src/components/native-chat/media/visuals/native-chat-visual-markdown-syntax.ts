// Parse assistant visual directives as markdown blocks so fences, quotes and lists retain their grammar.

import type { Node, Paragraph, Root, RootContent } from 'mdast'
import type { Extension as FromMarkdownExtension } from 'mdast-util-from-markdown'
import type { Processor, PluggableList } from 'unified'
import type { VFile } from 'vfile'
import {
  NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE,
  parseNativeChatDirectiveLine
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import { nativeChatMountedDirectives } from '../../../../../../shared/native-chat/visuals/native-chat-visual-markdown'
import { visualMicromarkExtension } from '../../../../../../shared/native-chat/visuals/native-chat-visual-micromark'

const TOKEN_TYPE = 'nativeChatVisual'
const VISUAL_MOUNT_LIMIT_DATA_KEY = 'nativeChatVisualMountLimit'

// Stable plugin identities keep settled blocks memoized as the prefix grows.
const VISUAL_MOUNT_LIMIT_PLUGINS = Array.from(
  { length: NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE },
  (_, limit) => () => (_tree: Root, file: VFile) => {
    file.data[VISUAL_MOUNT_LIMIT_DATA_KEY] = limit
  }
)

export function nativeChatVisualBlockRemarkPluginForPrefix(
  settledPrefix: string
): ((blockLine: number) => PluggableList[number] | undefined) | undefined {
  const mounted = nativeChatMountedDirectives(settledPrefix)
  if (mounted.size === 0) {
    return
  }
  return (blockLine) => {
    let prior = 0
    for (const line of mounted.keys()) {
      if (line < blockLine) {
        prior++
      }
    }
    return prior === 0
      ? undefined
      : VISUAL_MOUNT_LIMIT_PLUGINS[NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE - prior]
  }
}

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
  nonce: string,
  limit = NATIVE_CHAT_VISUAL_MAX_PER_MESSAGE
): void {
  let mounted = 0
  parent.children = parent.children.map((child) => {
    if (child.type === 'nativeChatVisual') {
      if (mounted >= limit) {
        return literalParagraph(child)
      }
      mounted++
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
      placeVisuals(child, nonce, 0)
    }
    return child
  })
}

/** Use an unguessable per-message nonce so reply HTML cannot forge mountable placeholders. */
export function remarkNativeChatVisuals(
  this: Processor,
  nonce: string
): (tree: Root, file?: VFile) => void {
  const data = this.data()
  data.micromarkExtensions = [...(data.micromarkExtensions ?? []), visualMicromarkExtension]
  data.fromMarkdownExtensions = [...(data.fromMarkdownExtensions ?? []), visualFromMarkdown]
  return (tree, file) => {
    const limit = file?.data[VISUAL_MOUNT_LIMIT_DATA_KEY]
    placeVisuals(tree, nonce, typeof limit === 'number' ? limit : undefined)
  }
}

export function nativeChatVisualRemarkPlugins(nonce: string): PluggableList {
  return [[remarkNativeChatVisuals, nonce]]
}
